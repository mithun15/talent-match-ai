// The chunking strategies on offer. Add fixed-size or parent-child chunking here.
import { createLlmDetector } from "./llm-structure";
import { createSectionAwareStrategy } from "./section-aware";
import type { ChunkingStrategy } from "./types";

const STRATEGIES: Record<string, (model: string) => ChunkingStrategy> = {
  "section-aware": (model) =>
    createSectionAwareStrategy(createLlmDetector(model)),
};

export function createChunkingStrategy(
  name: string,
  model: string,
): ChunkingStrategy {
  const create = STRATEGIES[name];
  if (!create) {
    throw new Error(
      `Unknown CHUNKING_STRATEGY "${name}". Available: ${Object.keys(STRATEGIES).join(", ")}.`,
    );
  }
  return create(model);
}

export type {
  ChunkDraft,
  ChunkingOptions,
  ChunkingStrategy,
  ParsedPage,
} from "./types";
