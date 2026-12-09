// Downloads the reranker model into RERANKER_CACHE_DIR. The Docker build runs
// this so containers start with the model already on disk instead of fetching
// it from Hugging Face at every start.
import { rerankScores } from "../indexer/rerank";

async function main(): Promise<void> {
  // rerankScores swallows errors and returns null, so check the result: a build
  // that silently skipped the model would only fail later, in production.
  const scores = await rerankScores("warm up", ["warm up"]);
  if (!scores) {
    console.error("Reranker model could not be loaded.");
    process.exit(1);
  }
  console.log("Reranker model is cached.");
}

void main();
