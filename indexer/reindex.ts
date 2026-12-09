// Re-processes every stored resume from its file in S3, e.g. after changing how
// chunking works. With --dry-run, shows the chunks and saves nothing.
import { shutdownTracing } from "../observability";
import { chunkResume } from "./chunk";
import { countTokens } from "./chunking/tokens";
import { assertRuntimeConfig, config } from "./config";
import type { ResumeUploadedEvent } from "./event";
import { parseResume } from "./parse";
import { processResumeUploaded } from "./pipeline";
import { downloadObject } from "./s3";
import { client, initVectorStore } from "./vectorstore";

/** One upload event per stored resume, rebuilt from its chunks' metadata. */
async function storedResumes(): Promise<ResumeUploadedEvent[]> {
  const events = new Map<string, ResumeUploadedEvent>();
  let offset: string | number | undefined;
  do {
    const page = await client.scroll(config.qdrant.collection, {
      limit: 200,
      offset,
      with_payload: ["metadata"],
    });
    for (const point of page.points) {
      const meta = point.payload!.metadata as Record<string, string>;
      events.set(meta.resumeId, {
        eventId: `reindex-${meta.resumeId}`,
        type: "resume.uploaded",
        version: 1,
        occurredAt: meta.uploadedAt,
        resume: {
          id: meta.resumeId,
          candidateId: meta.candidateId ?? undefined,
          bucket: meta.s3Bucket,
          key: meta.s3Key,
          originalName: meta.originalName,
          mimeType: meta.mimeType,
          size: 0, // not stored with the chunks, and not used for indexing
        },
      });
    }
    offset = page.next_page_offset as typeof offset;
  } while (offset != null);
  return [...events.values()];
}

async function preview(event: ResumeUploadedEvent): Promise<void> {
  const { resume } = event;
  const file = await downloadObject(resume.bucket, resume.key);
  const chunks = await chunkResume(
    await parseResume(file, resume.mimeType),
    event,
  );
  console.log(`\n${resume.originalName}: ${chunks.length} chunks`);
  for (const { pageContent, metadata: m } of chunks) {
    const details = [m.projectName, m.companyName, m.designation, m.employmentDates]
      .filter(Boolean)
      .join(" | ");
    console.log(
      `  ${String(m.chunkIndex).padStart(2)} ${m.section.padEnd(14)} ${String(countTokens(pageContent)).padStart(3)} tok` +
        ` p${m.pageNumbers?.join(",") ?? "-"} ${m.structureSource}  ${details}`,
    );
    console.log(`       "${pageContent.replace(/\s+/g, " ").slice(0, 90)}"`);
  }
}

async function main(): Promise<void> {
  assertRuntimeConfig();
  const dryRun = process.argv.includes("--dry-run");
  if (!dryRun) await initVectorStore();

  let failed = 0;
  for (const event of await storedResumes()) {
    try {
      if (dryRun) {
        await preview(event);
      } else {
        const { chunks } = await processResumeUploaded(event);
        console.log(`[reindex] ${event.resume.id}: ${chunks} chunks`);
      }
    } catch (error) {
      failed++;
      // Its old chunks are left in place.
      console.error(
        `[reindex] ${event.resume.id} failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  await shutdownTracing();
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[reindex] fatal:", error);
  process.exit(1);
});
