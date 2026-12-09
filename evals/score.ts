import type { CandidateMatch, ChunkMatch } from "../indexer/vectorstore"; // types only: no Qdrant connection
import {
  evidenceRecall,
  firstRelevantRank,
  hitAt1,
  recallAtK,
  reciprocalRank,
} from "./metrics";
import type { EvalCase } from "./types";

/**
 * natural: the query as a user types it. clean: without filler words.
 * byResume: the follow-up search the agent should make, restricted to one resume.
 */
export type Variant = "natural" | "clean" | "byResume";

/** The ranking methods the search reports for every chunk. */
export const METHODS = ["cosine", "bm25", "rrf", "rerank", "final"] as const;
type Method = (typeof METHODS)[number];

export interface RetrievalRun {
  caseId: string;
  family: EvalCase["family"];
  variant: Variant;
  query: string;
  /** Resume ids in the order the search returned them. */
  ranked: string[];
  hitAt1: number;
  recallAt3: number;
  recallAt10: number;
  mrr: number;
  evidenceRecall: number;
  /** Position of the first relevant resume (null = not returned). */
  firstRank: number | null;
  /**
   * For each method: the best (smallest) rank any chunk of a relevant resume
   * got from that method, among the chunks the search returned. Shows which
   * stage helped or hurt. Null = no relevant chunk was ranked by that method.
   */
  bestChunkRank: Record<Method, number | null>;
  /** What came back, for debugging a miss: the chunks per resume with where they sit in the resume. */
  returned: {
    resumeId: string;
    chunks: { chunkIndex: number; section: string | null; finalRank: number; text: string }[];
  }[];
  error?: string;
}

const rankOf = (chunk: ChunkMatch, method: Method): number | null =>
  ({
    cosine: chunk.cosineRank,
    bm25: chunk.bm25Rank,
    rrf: chunk.rrfRank,
    rerank: chunk.rerankRank,
    final: chunk.finalRank,
  })[method];

export function scoreRetrieval(
  testCase: EvalCase,
  variant: Variant,
  query: string,
  candidates: CandidateMatch[],
  /** Which scores make sense for this search; the rest are NaN and left out of averages. */
  scored: { ranking: boolean; evidence: boolean } = { ranking: true, evidence: true },
): RetrievalRun {
  const ranked = candidates.map((c) => c.resumeId);
  const relevant = testCase.relevant;
  const chunksByResume = new Map(candidates.map((c) => [c.resumeId, c.chunks.map((k) => k.text)]));

  const bestChunkRank = Object.fromEntries(
    METHODS.map((method) => {
      const ranks = candidates
        .filter((c) => relevant.includes(c.resumeId))
        .flatMap((c) => c.chunks.map((chunk) => rankOf(chunk, method)))
        .filter((r): r is number => r !== null);
      return [method, ranks.length ? Math.min(...ranks) : null];
    }),
  ) as Record<Method, number | null>;

  return {
    caseId: testCase.caseId,
    family: testCase.family,
    variant,
    query,
    ranked,
    hitAt1: scored.ranking ? hitAt1(ranked, relevant) : NaN,
    recallAt3: scored.ranking ? recallAtK(ranked, relevant, 3) : NaN,
    recallAt10: scored.ranking ? recallAtK(ranked, relevant, 10) : NaN,
    mrr: scored.ranking ? reciprocalRank(ranked, relevant) : NaN,
    evidenceRecall: scored.evidence ? evidenceRecall(testCase.evidence, chunksByResume) : NaN,
    firstRank: firstRelevantRank(ranked, relevant),
    bestChunkRank,
    returned: candidates.map((c) => ({
      resumeId: c.resumeId,
      chunks: c.chunks.map(({ chunkIndex, section, finalRank, text }) => ({
        chunkIndex, section, finalRank, text,
      })),
    })),
  };
}

