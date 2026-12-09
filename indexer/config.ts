import "dotenv/config";

function optionalNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, got "${raw}".`);
  }
  return value;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in your environment or .env file.`);
  return value;
}

export const config = {
  kafka: {
    brokers: (process.env.KAFKA_BROKERS ?? "localhost:9092")
      .split(",")
      .map((broker) => broker.trim())
      .filter(Boolean),
    clientId: process.env.KAFKA_INDEXER_CLIENT_ID ?? "talent-match-indexer",
    groupId: process.env.KAFKA_INDEXER_GROUP_ID ?? "resume-indexer",
    topic: process.env.KAFKA_RESUME_UPLOADED_TOPIC ?? "resume.uploaded",
    dlqTopic: process.env.KAFKA_RESUME_DLQ_TOPIC ?? "resume.uploaded.dlq",
    maxAttempts: optionalNumber("INDEXER_MAX_ATTEMPTS", 3),
  },
  aws: {
    region: process.env.AWS_REGION,
  },
  qdrant: {
    url: process.env.QDRANT_URL ?? "http://localhost:6333",
    apiKey: process.env.QDRANT_API_KEY || undefined,
    collection: process.env.QDRANT_COLLECTION ?? "resumes",
  },
  embeddings: {
    model: process.env.EMBEDDING_MODEL ?? "text-embedding-3-small",
    // Must match the model: 1536 for text-embedding-3-small, 3072 for -large.
    dimensions: optionalNumber("EMBEDDING_DIMENSIONS", 1536),
  },
  reranker: {
    // Local cross-encoder; "none" turns reranking off.
    model: process.env.RERANKER_MODEL || "mixedbread-ai/mxbai-rerank-xsmall-v1",
  },
  chunking: {
    strategy: process.env.CHUNKING_STRATEGY || "section-aware",
    // Chat model that finds sections, jobs and projects in a resume.
    structureModel:
      process.env.STRUCTURE_MODEL || process.env.OPENAI_MODEL || "gpt-4o-mini",
    // All in tokens. Blocks up to the maximum stay whole; longer ones are split
    // into pieces of up to the target size.
    targetTokens: optionalNumber("CHUNK_TARGET_TOKENS", 400),
    maxTokens: optionalNumber("CHUNK_MAX_TOKENS", 500),
    overlapTokens: optionalNumber("CHUNK_OVERLAP_TOKENS", 50),
    minTokens: optionalNumber("CHUNK_MIN_TOKENS", 50),
  },
};

export function assertRuntimeConfig(): void {
  required("OPENAI_API_KEY");
  const { targetTokens, maxTokens, overlapTokens, minTokens } = config.chunking;
  if (targetTokens > maxTokens || Math.max(overlapTokens, minTokens) >= targetTokens) {
    throw new Error(
      "Chunk sizes need CHUNK_TARGET_TOKENS <= CHUNK_MAX_TOKENS, with overlap and minimum below the target.",
    );
  }
}
