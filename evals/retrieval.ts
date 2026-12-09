import { searchResumes } from "../indexer/vectorstore";
import { scoreRetrieval, type RetrievalRun, type Variant } from "./score";
import type { EvalCase } from "./types";

export { METHODS, scoreRetrieval, type RetrievalRun, type Variant } from "./score";

/** Cases with no relevant resume (negatives, refusals) can't be scored on retrieval. */
export const isRetrievalCase = (c: EvalCase): boolean =>
  c.relevant.length > 0 && c.family !== "safety";

export async function runRetrieval(testCases: EvalCase[]): Promise<RetrievalRun[]> {
  const runs: RetrievalRun[] = [];
  for (const testCase of testCases.filter(isRetrievalCase)) {
    // A broad search shows only 2 chunks per resume, so it can find WHO but not
    // the whole story. History questions are therefore scored in two steps:
    // find the person (ranking), then search inside their resume (evidence).
    const history = testCase.family === "history";
    const variants: { variant: Variant; query: string; resumeIds?: string[]; scored: { ranking: boolean; evidence: boolean } }[] = [
      { variant: "natural", query: testCase.query, scored: { ranking: true, evidence: !history } },
    ];
    if (testCase.cleanQuery) variants.push({ variant: "clean", query: testCase.cleanQuery, scored: { ranking: true, evidence: true } });
    if (history) variants.push({ variant: "byResume", query: testCase.query, resumeIds: testCase.relevant, scored: { ranking: false, evidence: true } });

    for (const { variant, query, resumeIds, scored } of variants) {
      try {
        const candidates = await searchResumes(query, resumeIds);
        runs.push(scoreRetrieval(testCase, variant, query, candidates, scored));
      } catch (error) {
        // A crashed search is "unavailable", never a pass or a fail.
        runs.push({
          caseId: testCase.caseId, family: testCase.family, variant, query,
          ranked: [], hitAt1: NaN, recallAt3: NaN, recallAt10: NaN, mrr: NaN,
          evidenceRecall: NaN, firstRank: null, returned: [],
          bestChunkRank: { cosine: null, bm25: null, rrf: null, rerank: null, final: null },
          error: String(error),
        });
      }
    }
  }
  return runs;
}
