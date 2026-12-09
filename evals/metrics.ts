import type { Evidence } from "./types";

/**
 * Retrieval metrics. All take the resumes in the order the search returned
 * them (best first) and the resumes that SHOULD have been returned.
 */

/** 1-based position of the first relevant resume, or null if none was returned. */
export function firstRelevantRank(ranked: string[], relevant: string[]): number | null {
  const index = ranked.findIndex((id) => relevant.includes(id));
  return index === -1 ? null : index + 1;
}

/** Was the very first result a relevant resume? (1 or 0) */
export function hitAt1(ranked: string[], relevant: string[]): number {
  return ranked.length > 0 && relevant.includes(ranked[0]) ? 1 : 0;
}

/** Share of the relevant resumes found in the top k. 1 means none were missed. */
export function recallAtK(ranked: string[], relevant: string[], k: number): number {
  if (!relevant.length) return 1;
  const top = new Set(ranked.slice(0, k));
  return relevant.filter((id) => top.has(id)).length / relevant.length;
}

/** Reciprocal rank: 1 for first place, 0.5 for second, 0.33 for third, 0 if missing. */
export function reciprocalRank(ranked: string[], relevant: string[]): number {
  const rank = firstRelevantRank(ranked, relevant);
  return rank === null ? 0 : 1 / rank;
}

/** Lowercase and collapse whitespace, so PDF line wraps don't break matching. */
export const normalize = (text: string): string =>
  text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Share of the required evidence found in the chunks returned for the right
 * resume. This asks "did the search return the text that proves it?", which is
 * stricter than "did it return the right resume?".
 */
export function evidenceRecall(
  evidence: Evidence[],
  chunksByResume: Map<string, string[]>,
): number {
  if (!evidence.length) return 1;
  const found = evidence.filter(({ resumeId, text }) => {
    const proofs = [text].flat().map(normalize);
    return (chunksByResume.get(resumeId) ?? []).some((chunk) =>
      proofs.some((proof) => normalize(chunk).includes(proof)),
    );
  });
  return found.length / evidence.length;
}

export const mean = (values: number[]): number =>
  values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : NaN;
