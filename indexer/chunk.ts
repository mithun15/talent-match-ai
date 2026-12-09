import { Document } from "@langchain/core/documents";
import { createHash } from "node:crypto";
import {
  createChunkingStrategy,
  type ChunkingStrategy,
  type ParsedPage,
} from "./chunking";
import { config } from "./config";
import type { ResumeUploadedEvent } from "./event";

// Fixed namespace so chunk point IDs are stable across runs and redeliveries.
const POINT_ID_NAMESPACE = "6f1c1d62-5a0e-4a57-9f55-3d0f8f6a2b11";

/** UUIDv5 of resumeId + chunkIndex; also the chunk's Qdrant point ID. */
function chunkId(resumeId: string, chunkIndex: number): string {
  const hash = createHash("sha1")
    .update(Buffer.from(POINT_ID_NAMESPACE.replace(/-/g, ""), "hex"))
    .update(`${resumeId}:${chunkIndex}`)
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let strategy: ChunkingStrategy | undefined;

export async function chunkResume(
  pages: ParsedPage[],
  event: ResumeUploadedEvent,
): Promise<Document[]> {
  strategy ??= createChunkingStrategy(
    config.chunking.strategy,
    config.chunking.structureModel,
  );
  const drafts = await strategy(pages, config.chunking);
  const { resume } = event;

  return drafts.map(
    ({ text, ...details }, chunkIndex) =>
      new Document({
        pageContent: text,
        metadata: {
          candidateId: resume.candidateId ?? null,
          resumeId: resume.id,
          chunkId: chunkId(resume.id, chunkIndex),
          chunkIndex,
          totalChunks: drafts.length,
          ...details,
          originalName: resume.originalName,
          mimeType: resume.mimeType,
          s3Bucket: resume.bucket,
          s3Key: resume.key,
          uploadedAt: event.occurredAt,
        },
      }),
  );
}
