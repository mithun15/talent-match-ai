// Local cross-encoder reranker: reads the query and each chunk together and
// scores how relevant the chunk is. Runs on this machine, so resume text isn't
// sent anywhere. The model is downloaded from Hugging Face on first use.
import { resolve } from "node:path";
import { config } from "./config";

type Scorer = (query: string, texts: string[]) => Promise<number[]>;

let loading: Promise<Scorer> | undefined;

async function loadModel(): Promise<Scorer> {
  // Imported here so processes that never search don't load the model runtime.
  const { AutoModelForSequenceClassification, AutoTokenizer, env } =
    await import("@huggingface/transformers");
  // Outside node_modules, so reinstalling doesn't delete the download. Docker
  // images set RERANKER_CACHE_DIR to a folder that was filled at build time.
  env.cacheDir = resolve(process.env.RERANKER_CACHE_DIR || ".models");

  const tokenizer = await AutoTokenizer.from_pretrained(config.reranker.model);
  const model = await AutoModelForSequenceClassification.from_pretrained(
    config.reranker.model,
    { dtype: "q8" },
  );

  return async (query, texts) => {
    const inputs = tokenizer(
      texts.map(() => query),
      { text_pair: texts, padding: true, truncation: true },
    );
    const { logits } = await model(inputs);
    return Array.from(logits.data as Float32Array);
  };
}

function getScorer(): Promise<Scorer> {
  loading ??= loadModel().catch((error) => {
    loading = undefined; // try again on the next search
    throw error;
  });
  return loading;
}

/**
 * One relevance score per text: higher is better and it can be negative.
 * Returns null when reranking is off or fails, so search still works without it.
 */
export async function rerankScores(
  query: string,
  texts: string[],
): Promise<number[] | null> {
  if (config.reranker.model === "none" || !texts.length) return null;
  try {
    const score = await getScorer();
    return await score(query, texts);
  } catch (error) {
    console.warn("[rerank] unavailable, using RRF order:", error);
    return null;
  }
}

/** Loads the model ahead of the first search. */
export function warmUpReranker(): void {
  void rerankScores("warm up", ["warm up"]);
}
