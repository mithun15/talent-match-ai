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
  queue: {
    // SQS queue the upload API writes to, and the dead-letter queue for failures.
    url: process.env.SQS_QUEUE_URL,
    dlqUrl: process.env.SQS_DLQ_URL,
    // Receives per message before it goes to the DLQ. Keep it <= the queue's
    // own maxReceiveCount, or the queue gives up first and the DLQ message
    // carries no error text.
    maxAttempts: optionalNumber("INDEXER_MAX_ATTEMPTS", 3),
    waitSeconds: Math.min(optionalNumber("SQS_WAIT_SECONDS", 20), 20),
    retryBackoffSeconds: optionalNumber("INDEXER_RETRY_BACKOFF_SECONDS", 30),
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

/** Extra checks for the long-running indexer. Reindex doesn't use the queue. */
export function assertQueueConfig(): void {
  required("SQS_QUEUE_URL");
  required("SQS_DLQ_URL");
}

export function assertRuntimeConfig(): void {
  required("OPENAI_API_KEY");
  const { targetTokens, maxTokens, overlapTokens, minTokens } = config.chunking;
  if (targetTokens > maxTokens || Math.max(overlapTokens, minTokens) >= targetTokens) {
    throw new Error(
      "Chunk sizes need CHUNK_TARGET_TOKENS <= CHUNK_MAX_TOKENS, with overlap and minimum below the target.",
    );
  }
}
