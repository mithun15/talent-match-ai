import { Tiktoken } from "js-tiktoken/lite";
import cl100k from "js-tiktoken/ranks/cl100k_base";

// The tokenizer of OpenAI's text-embedding-3 models. Ranks are bundled, so
// counting needs no network.
const encoder = new Tiktoken(cl100k);

export function countTokens(text: string): number {
  // The encoder gets very slow on huge unbroken strings (a damaged PDF can
  // produce them), so those are counted in slices.
  return text.split(/(\S{200})/).reduce(
    // Resume text may contain anything, so don't reject "special token" strings.
    (total, part) => total + (part ? encoder.encode(part, [], []).length : 0),
    0,
  );
}
