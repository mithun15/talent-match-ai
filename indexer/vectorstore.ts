import { Document } from "@langchain/core/documents";
import { OpenAIEmbeddings } from "@langchain/openai";
import { QdrantVectorStore } from "@langchain/qdrant";
import { QdrantClient } from "@qdrant/js-client-rest";
import { createHash } from "node:crypto";
import { config } from "./config";

// Fixed namespace so chunk point IDs are stable across runs and redeliveries.
const POINT_ID_NAMESPACE = "6f1c1d62-5a0e-4a57-9f55-3d0f8f6a2b11";

function uuidV5(name: string, namespace: string): string {
  const hash = createHash("sha1")
    .update(Buffer.from(namespace.replace(/-/g, ""), "hex"))
    .update(name)
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const client = new QdrantClient({
  url: config.qdrant.url,
  apiKey: config.qdrant.apiKey,
});

const embeddings = new OpenAIEmbeddings({
  model: config.embeddings.model,
  dimensions: config.embeddings.dimensions,
});

const store = new QdrantVectorStore(embeddings, {
  client,
  collectionName: config.qdrant.collection,
  collectionConfig: {
    vectors: { size: config.embeddings.dimensions, distance: "Cosine" },
  },
});

/** Creates the collection and the resumeId payload index if they don't exist yet. */
export async function initVectorStore(): Promise<void> {
  await store.ensureCollection();
  await client.createPayloadIndex(config.qdrant.collection, {
    field_name: "metadata.resumeId",
    field_schema: "keyword",
    wait: true,
  });
}

/**
 * Embeds and upserts chunks. IDs are derived from resumeId + chunkIndex, so a
 * redelivered event overwrites the same points instead of creating duplicates.
 */
export async function saveChunks(chunks: Document[]): Promise<void> {
  const ids = chunks.map((chunk) =>
    uuidV5(
      `${chunk.metadata.resumeId}:${chunk.metadata.chunkIndex}`,
      POINT_ID_NAMESPACE,
    ),
  );
  await store.addDocuments(chunks, { ids });
}
