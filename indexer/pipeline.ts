import { chunkResume } from "./chunk";
import type { ResumeUploadedEvent } from "./event";
import { parseResume } from "./parse";
import { downloadObject } from "./s3";
import { saveChunks } from "./vectorstore";

/** download → parse → chunk → embed → upsert. Safe to run twice for the same event. */
export async function processResumeUploaded(
  event: ResumeUploadedEvent,
): Promise<{ chunks: number }> {
  const { resume } = event;

  const file = await downloadObject(resume.bucket, resume.key);
  const text = await parseResume(file, resume.mimeType);
  const chunks = await chunkResume(text, event);
  await saveChunks(chunks);

  return { chunks: chunks.length };
}
