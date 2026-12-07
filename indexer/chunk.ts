import { Document } from "@langchain/core/documents";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { config } from "./config";
import type { ResumeUploadedEvent } from "./event";

const splitter = new RecursiveCharacterTextSplitter({
  chunkSize: config.chunking.size,
  chunkOverlap: config.chunking.overlap,
});

export async function chunkResume(
  text: string,
  event: ResumeUploadedEvent,
): Promise<Document[]> {
  const pieces = await splitter.splitText(text);
  const { resume } = event;

  return pieces.map(
    (pageContent, chunkIndex) =>
      new Document({
        pageContent,
        metadata: {
          resumeId: resume.id,
          chunkIndex,
          totalChunks: pieces.length,
          originalName: resume.originalName,
          mimeType: resume.mimeType,
          s3Bucket: resume.bucket,
          s3Key: resume.key,
          uploadedAt: event.occurredAt,
        },
      }),
  );
}
