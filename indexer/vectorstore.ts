import { Document } from "@langchain/core/documents";
import { startActiveObservation } from "@langfuse/tracing";
import { OpenAIEmbeddings } from "@langchain/openai";
import { QdrantClient } from "@qdrant/js-client-rest";
import { config } from "./config";
import { rerankScores } from "./rerank";

export const client = new QdrantClient({
  url: config.qdrant.url,
  apiKey: config.qdrant.apiKey,
});

const embeddings = new OpenAIEmbeddings({
  model: config.embeddings.model,
  dimensions: config.embeddings.dimensions,
});

// Chunks have an unnamed dense vector (OpenAI) and a sparse "bm25" one.
const SPARSE = "bm25";

/**
 * Input for Qdrant's built-in BM25, used for both chunks and queries. Its
 * tokenizer drops symbols, so C++, C# and C would otherwise all become "c".
 */
function bm25Input(text: string) {
  return {
    text: text
      .replace(/\bc\+\+/gi, " cplusplus ")
      .replace(/\bc#/gi, " csharp ")
      .replace(/\bf#/gi, " fsharp ")
      .replace(/(\b(?:asp|vb|ado)|(?<!\w))\.net\b/gi, "$1 dotnet "),
    model: "qdrant/bm25",
    // Roughly the average words per section-aware chunk.
    options: { avg_len: 70 },
  };
}

/** Adds BM25 vectors to chunks saved without them, using their stored text. */
async function backfillSparseVectors(): Promise<void> {
  const { collection } = config.qdrant;
  let offset: string | number | undefined;
  do {
    const page = await client.scroll(collection, {
      filter: { must_not: [{ has_vector: SPARSE }] },
      limit: 100,
      offset,
      with_payload: ["content"],
    });
    if (page.points.length) {
      await client.updateVectors(collection, {
        wait: true,
        points: page.points.map((point) => ({
          id: point.id,
          vector: { [SPARSE]: bm25Input(String(point.payload?.content)) },
        })),
      });
      console.log(
        `[indexer] added BM25 vectors to ${page.points.length} chunks`,
      );
    }
    offset = page.next_page_offset as typeof offset;
  } while (offset != null);
}

/**
 * Creates the collection and the resumeId payload index if they don't exist yet,
 * and upgrades a dense-only collection to hybrid. Safe to run repeatedly.
 */
export async function initVectorStore(): Promise<void> {
  const { collection } = config.qdrant;
  // The IDF modifier is what makes the sparse scores BM25.
  const sparseParams = { modifier: "idf" as const };

  if (!(await client.collectionExists(collection)).exists) {
    await client.createCollection(collection, {
      vectors: { size: config.embeddings.dimensions, distance: "Cosine" },
      sparse_vectors: { [SPARSE]: sparseParams },
    });
  } else {
    const { params } = (await client.getCollection(collection)).config;
    if (!params.sparse_vectors?.[SPARSE]) {
      await client.createVectorName(collection, SPARSE, {
        sparse: sparseParams,
      });
    }
    await backfillSparseVectors();
  }

  // The fields searches filter on, or are likely to.
  for (const field of [
    "resumeId",
    "candidateId",
    "section",
    "companyName",
    "designation",
  ]) {
    await client.createPayloadIndex(collection, {
      field_name: `metadata.${field}`,
      field_schema: "keyword",
      wait: true,
    });
  }
}

/**
 * Embeds and upserts one resume's chunks, then removes any left from an earlier
 * run. IDs come from resumeId + chunkIndex, so a redelivered event overwrites
 * the same points instead of creating duplicates.
 */
export async function saveChunks(chunks: Document[]): Promise<void> {
  if (!chunks.length) return;
  const { collection } = config.qdrant;
  const ids = chunks.map((chunk) => String(chunk.metadata.chunkId));
  const dense = await embeddings.embedDocuments(
    chunks.map((chunk) => chunk.pageContent),
  );
  await client.upsert(collection, {
    wait: true,
    points: chunks.map((chunk, i) => ({
      id: ids[i],
      vector: { "": dense[i], [SPARSE]: bm25Input(chunk.pageContent) },
      payload: { content: chunk.pageContent, metadata: chunk.metadata },
    })),
  });
  // After the upsert, so the resume stays searchable if anything fails.
  await client.delete(collection, {
    wait: true,
    filter: {
      must: [
        {
          key: "metadata.resumeId",
          match: { value: chunks[0].metadata.resumeId },
        },
      ],
      must_not: [{ has_id: ids }],
    },
  });
}

const MAX_CHUNKS = 20;
const MAX_CANDIDATES = 10;
// How many chunks each of the two searches contributes to the fusion.
const PREFETCH = 100;
// What the reranker reads: the best RRF chunks of the best RRF resumes. Capped
// per resume so one long resume can't fill the pool.
const RERANK_RESUMES = 12;
const RERANK_CHUNKS_PER_RESUME = 4;

export interface CandidateMatch {
  resumeId: string;
  fileName: string;
  /** Final score of the candidate's best chunk. */
  score: number;
  chunks: ChunkMatch[];
}

/** Ranks start at 1 and are positions among all searched chunks. */
export interface ChunkMatch {
  chunkIndex: number;
  /**
   * Where in the resume the text comes from, as recorded when it was indexed.
   * Lets the reader tell a job from a project. Null when not detected.
   */
  section: string | null;
  companyName: string | null;
  designation: string | null;
  projectName: string | null;
  /** Results are ordered by this: RRF of the fused and cross-encoder ranks. */
  finalRank: number;
  finalScore: number;
  /**
   * Cross-encoder rank (among the reranked chunks) and score. Both null when the
   * reranker is off or failed; the final order is then the RRF one.
   */
  rerankRank: number | null;
  rerankScore: number | null;
  /** Reciprocal Rank Fusion of the two ranks below. */
  rrfRank: number;
  rrfScore: number;
  /** Null when outside the top PREFETCH of the cosine search. */
  cosineRank: number | null;
  cosine: number;
  /** Both null when the chunk shares no keyword with the query. */
  bm25Rank: number | null;
  bm25: number | null;
  text: string;
}

/** Payload shape written by saveChunks. */
interface ChunkPayload {
  content: string;
  metadata: {
    resumeId: string;
    chunkIndex: number;
    originalName: string;
    section?: string | null;
    companyName?: string | null;
    designation?: string | null;
    projectName?: string | null;
  };
}

type Hit = { id: string | number; score: number; payload?: unknown };

/**
 * Reciprocal Rank Fusion: each list a chunk appears in adds 1 / (rank + 1),
 * which matches Qdrant's default. Done here so the ranks shown to the user are
 * exactly the ones behind each score.
 */
function fuseByRank(byCosine: Hit[], byBm25: Hit[]) {
  const ranks = (hits: Hit[]) => new Map(hits.map((hit, i) => [hit.id, i + 1]));
  const cosineRanks = ranks(byCosine);
  const bm25Ranks = ranks(byBm25);
  const unique = new Map([...byCosine, ...byBm25].map((hit) => [hit.id, hit]));

  return [...unique.values()]
    .map(({ id, payload }) => {
      const cosineRank = cosineRanks.get(id) ?? null;
      const bm25Rank = bm25Ranks.get(id) ?? null;
      const rrfScore = [cosineRank, bm25Rank].reduce<number>(
        (sum, rank) => sum + (rank ? 1 / (rank + 1) : 0),
        0,
      );
      return { id, payload, cosineRank, bm25Rank, rrfScore };
    })
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .map((hit, i) => ({ ...hit, rrfRank: i + 1 }));
}

/**
 * Final order: RRF again, over each chunk's place in the fused ranking and in the
 * cross-encoder's. The cross-encoder alone is good with descriptive queries but
 * can bury exact term matches, so it doesn't get the last word. Without a
 * reranker, the order stays the fused one.
 */
async function rerank<
  T extends Omit<Hit, "score"> & { rrfRank: number; rrfScore: number },
>(
  query: string,
  hits: T[],
) {
  const pool = [...hits].sort((a, b) => a.rrfRank - b.rrfRank);
  const scores = await startActiveObservation("rerank", async (span) => {
    span.update({
      input: { query, chunks: pool.length },
      metadata: { model: config.reranker.model },
    });
    return rerankScores(
      query,
      pool.map((hit) => (hit.payload as ChunkPayload).content),
    );
  });

  // Each chunk's place in the cross-encoder's order, starting at 1.
  const rerankRanks = new Map(
    scores
      ? pool
          .map((hit, i) => ({ id: hit.id, score: scores[i] }))
          .sort((a, b) => b.score - a.score)
          .map(({ id }, i) => [id, i + 1])
      : [],
  );

  return pool
    .map((hit, i) => {
      const rerankRank = rerankRanks.get(hit.id) ?? null;
      return {
        ...hit,
        rerankRank,
        rerankScore: scores?.[i] ?? null,
        finalScore: rerankRank
          ? 1 / (i + 2) + 1 / (rerankRank + 1)
          : hit.rrfScore,
      };
    })
    .sort((a, b) => b.finalScore - a.finalScore)
    .map((hit, i) => ({ ...hit, finalRank: i + 1 }));
}

/** Takes best-first hits and keeps the top resumes with their top chunks. */
function groupByResume<T extends { payload?: unknown }>(
  hits: T[],
  maxResumes: number,
  maxChunks: number,
): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const hit of hits) {
    const { resumeId } = (hit.payload as ChunkPayload).metadata;
    const group = groups.get(resumeId);
    if (!group) {
      if (groups.size < maxResumes) groups.set(resumeId, [hit]);
    } else if (group.length < maxChunks) {
      group.push(hit);
    }
  }
  return [...groups];
}

/**
 * Hybrid (dense + BM25) search with reranking, grouped by resume so one long
 * resume can't take all the slots. Returns at most MAX_CHUNKS chunks, best candidate first.
 * Pass resumeIds to search only within those resumes.
 */
export async function searchResumes(
  query: string,
  resumeIds: string[] = [],
): Promise<CandidateMatch[]> {
  return startActiveObservation(
    "qdrant-search",
    async (span) => {
      span.update({ input: { query, resumeIds } });
      const matches = await queryResumes(query, resumeIds);
      // Scores only: the chunk text is already in the tool's output.
      span.update({
        output: matches.map(({ resumeId, score, chunks }) => ({
          resumeId,
          score,
          chunks: chunks.map(({ text, ...scores }) => scores),
        })),
      });
      return matches;
    },
    { asType: "retriever" },
  );
}

async function queryResumes(
  query: string,
  resumeIds: string[],
): Promise<CandidateMatch[]> {
  const { collection } = config.qdrant;
  // The indexer creates the collection, so it may not exist yet.
  if (!(await client.collectionExists(collection)).exists) return [];

  const ids = [...new Set(resumeIds)];
  const limit = ids.length ? Math.min(ids.length, MAX_CHUNKS) : MAX_CANDIDATES;

  const dense = await embeddings.embedQuery(query);
  const sparse = bm25Input(query);
  const filter = ids.length
    ? { must: [{ key: "metadata.resumeId", match: { any: ids } }] }
    : undefined;

  // Fused and grouped here: Qdrant's queryGroups re-runs fusion on subsets while
  // filling groups, which makes the ranks inconsistent.
  const [byCosine, byBm25] = (
    await client.queryBatch(collection, {
      searches: [
        { query: dense, filter, limit: PREFETCH, with_payload: true },
        {
          query: sparse,
          using: SPARSE,
          filter,
          limit: PREFETCH,
          with_payload: true,
        },
      ],
    })
  ).map(({ points }) => points);

  const perResume = Math.floor(MAX_CHUNKS / limit);
  const pool = groupByResume(
    fuseByRank(byCosine, byBm25),
    ids.length ? limit : RERANK_RESUMES,
    Math.max(perResume, RERANK_CHUNKS_PER_RESUME),
  ).flatMap(([, hits]) => hits);
  const groups = groupByResume(await rerank(query, pool), limit, perResume);

  const scores = (hits: Hit[]) => new Map(hits.map((h) => [h.id, h.score]));
  const cosines = scores(byCosine);
  const keywords = scores(byBm25);

  // A chunk can be in one search's top PREFETCH but beyond the other's, so
  // look up the score that is missing.
  const missing = groups
    .flatMap(([, hits]) => hits.map((hit) => hit.id))
    .filter(
      (id) =>
        !cosines.has(id) || (!keywords.has(id) && byBm25.length === PREFETCH),
    );
  if (missing.length) {
    const only = { must: [{ has_id: missing }] };
    const [moreCosines, moreKeywords] = await client
      .queryBatch(collection, {
        searches: [
          { query: dense, filter: only, limit: missing.length },
          { query: sparse, using: SPARSE, filter: only, limit: missing.length },
        ],
      })
      .then((results) => results.map(({ points }) => points));
    for (const p of moreCosines) cosines.set(p.id, p.score);
    for (const p of moreKeywords) keywords.set(p.id, p.score);
  }

  return groups.map(([resumeId, hits]) => {
    const payload = (hit: (typeof hits)[number]) => hit.payload as ChunkPayload;

    return {
      resumeId,
      fileName: payload(hits[0]).metadata.originalName,
      score: hits[0].finalScore,
      chunks: hits.map((hit) => ({
        chunkIndex: payload(hit).metadata.chunkIndex,
        section: payload(hit).metadata.section || null,
        companyName: payload(hit).metadata.companyName || null,
        designation: payload(hit).metadata.designation || null,
        projectName: payload(hit).metadata.projectName || null,
        finalRank: hit.finalRank,
        finalScore: hit.finalScore,
        rerankRank: hit.rerankRank,
        rerankScore: hit.rerankScore,
        rrfRank: hit.rrfRank,
        rrfScore: hit.rrfScore,
        cosineRank: hit.cosineRank,
        cosine: cosines.get(hit.id) ?? 0,
        bm25Rank: hit.bm25Rank,
        bm25: keywords.get(hit.id) ?? null,
        text: payload(hit).content,
      })),
    };
  });
}
