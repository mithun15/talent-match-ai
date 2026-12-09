/**
 * Import this FIRST in every eval entry point. It points the indexer and the
 * agent at a separate Qdrant collection, so evals can never read or write the
 * real "resumes" collection.
 *
 * indexer/config.ts reads QDRANT_COLLECTION when it is first imported, and
 * dotenv does not override a variable that is already set, so setting it here wins.
 */
export const EVAL_COLLECTION = process.env.EVAL_QDRANT_COLLECTION ?? "resumes-eval";

if (EVAL_COLLECTION === "resumes" || !EVAL_COLLECTION.endsWith("-eval")) {
  throw new Error(
    `Refusing to run: eval collection "${EVAL_COLLECTION}" must end in "-eval" and must not be "resumes".`,
  );
}
process.env.QDRANT_COLLECTION = EVAL_COLLECTION;

/** Second line of defence: check what the app actually resolved to. */
export function assertEvalCollection(resolved: string): void {
  if (resolved !== EVAL_COLLECTION) {
    throw new Error(
      `Refusing to run: the app is using collection "${resolved}", not "${EVAL_COLLECTION}". Was evals/env.ts imported first?`,
    );
  }
}
