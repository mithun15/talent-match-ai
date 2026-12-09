import { startActiveObservation } from "@langfuse/tracing";
import { chunkResume } from "./chunk";
import { NonRetryableError } from "./errors";
import type { ResumeUploadedEvent } from "./event";
import { parseResume } from "./parse";
import { downloadObject } from "./s3";
import { saveChunks } from "./vectorstore";

/** download → parse → chunk → embed → upsert. Safe to run twice for the same event. */
export async function processResumeUploaded(
  event: ResumeUploadedEvent,
): Promise<{ chunks: number }> {
  const { resume } = event;

  // Spans record IDs, sizes and timings, never the resume's text.
  return startActiveObservation("index-resume", async (span) => {
    span.update({
      input: {
        resumeId: resume.id,
        mimeType: resume.mimeType,
        size: resume.size,
      },
    });

    const file = await startActiveObservation("download", () =>
      downloadObject(resume.bucket, resume.key),
    );
    const pages = await startActiveObservation("parse", () =>
      parseResume(file, resume.mimeType),
    );
    const chunks = await startActiveObservation("chunk", async (chunking) => {
      const result = await chunkResume(pages, event);
      chunking.update({
        metadata: {
          structureSource: result[0]?.metadata.structureSource,
          sections: result.map((chunk) => chunk.metadata.section),
        },
      });
      return result;
    });
    if (!chunks.length) throw new NonRetryableError("Nothing to index.");
    await startActiveObservation("embed-and-upsert", () => saveChunks(chunks));

    const result = { chunks: chunks.length };
    span.update({ output: result });
    return result;
  });
}
