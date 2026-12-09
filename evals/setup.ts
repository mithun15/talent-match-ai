import { assertEvalCollection, EVAL_COLLECTION } from "./env"; // must be first
import { chunkResume } from "../indexer/chunk";
import { config } from "../indexer/config";
import { client, initVectorStore, saveChunks } from "../indexer/vectorstore";
import { resumes, resumeText } from "./data";

/** Rebuilds the eval collection from the invented resumes. Never touches "resumes". */
async function main() {
  assertEvalCollection(config.qdrant.collection);
  console.log(`Rebuilding collection "${EVAL_COLLECTION}"…`);

  if ((await client.collectionExists(EVAL_COLLECTION)).exists) {
    await client.deleteCollection(EVAL_COLLECTION);
  }
  await initVectorStore();

  for (const resume of resumes) {
    // The same chunker the real indexer uses; only download and PDF parsing are skipped.
    const chunks = await chunkResume([{ pageNumber: null, text: resumeText(resume) }], {
      eventId: `eval-${resume.id}`,
      type: "resume.uploaded",
      version: 1,
      occurredAt: new Date().toISOString(),
      resume: {
        id: resume.id,
        bucket: "eval",
        key: resume.textFile,
        originalName: resume.fileName,
        mimeType: "text/plain",
        size: 0,
      },
    });
    await saveChunks(chunks);
    const sections = chunks.map((c) => c.metadata.section).join(",");
    console.log(`${resume.fileName}: ${chunks.length} chunks [${sections}]`);
  }

  const { points_count } = (await client.getCollection(EVAL_COLLECTION));
  console.log(`Done: ${points_count} chunks from ${resumes.length} resumes in "${EVAL_COLLECTION}".`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
