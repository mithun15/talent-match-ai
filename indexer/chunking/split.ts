// Token-aware splitting of one long block. Cuts only between whole bullets or
// sentences where possible, and never inside a word.
import { findDateRange, isBullet } from "./rules";
import { countTokens } from "./tokens";
import type { ChunkingOptions } from "./types";

export interface SourceLine {
  text: string;
  page: number | null;
}

export interface Unit {
  text: string;
  /** What separates this unit from the one before it. */
  glue: string;
  pages: (number | null)[];
}

/** Groups lines into bullets and sentences, keeping PDF line wraps together. */
export function toUnits(lines: SourceLine[]): Unit[] {
  const units: Unit[] = [];
  let open = false;
  for (const { text, page } of lines) {
    if (!text.trim()) {
      open = false;
      continue;
    }
    const startsNew =
      !open ||
      isBullet(text) ||
      /^\s*[^:]{2,40}:(\s|$)/.test(text) || // "Languages: Python, SQL"
      !!findDateRange(text);
    if (startsNew) {
      units.push({ text, glue: "\n", pages: [page] });
    } else {
      const unit = units.at(-1)!;
      unit.text += `\n${text}`;
      unit.pages.push(page);
    }
    open = !/[.!?:;]\s*$/.test(text);
  }
  return units;
}

// Tried in order. Each cuts *after* the separator, so pieces rejoin exactly.
const BOUNDARIES = [
  /(?<=[.!?]\s)/, // sentences
  /(?<=[,;|·•]\s)/, // list items, so "Azure Blob Storage" stays whole
  /(?<=\n)/, // lines
  /(?<=\s)/, // words
];

/** Breaks a unit that is too big on its own. */
function breakUp(unit: Unit, limit: number, level = 0): Unit[] {
  if (countTokens(unit.text) <= limit || level >= BOUNDARIES.length) {
    return [unit];
  }
  const parts = unit.text.split(BOUNDARIES[level]);
  if (parts.length === 1) return breakUp(unit, limit, level + 1);
  return parts
    .map((text, i) => ({ ...unit, text, glue: i === 0 ? unit.glue : "" }))
    .flatMap((part) => breakUp(part, limit, level + 1));
}

export const joinUnits = (units: Unit[]): string =>
  units
    .map((unit, i) => (i === 0 ? "" : unit.glue) + unit.text)
    .join("")
    .trim();

/** Whole units (or whole sentences) from the end of a piece, to repeat. */
function overlapFrom(units: Unit[], budget: number): Unit[] {
  const tail: Unit[] = [];
  for (let i = units.length - 1; i > 0; i--) {
    if (countTokens(joinUnits([units[i], ...tail])) > budget) break;
    tail.unshift(units[i]);
  }
  if (tail.length) return tail;

  const sentences = units.at(-1)!.text.split(BOUNDARIES[0]);
  let text = "";
  for (let i = sentences.length - 1; i > 0; i--) {
    if (countTokens(sentences[i] + text) > budget) break;
    text = sentences[i] + text;
  }
  return text ? [{ ...units.at(-1)!, text, glue: "\n" }] : [];
}

/**
 * Packs units into pieces of up to targetTokens, each starting with the end of
 * the one before. reserved is room kept for a context line added by the caller.
 */
export function splitUnits(
  units: Unit[],
  options: ChunkingOptions,
  reserved: number,
): Unit[][] {
  const target = options.targetTokens - reserved;
  const max = options.maxTokens - reserved;
  const size = (list: Unit[]) => countTokens(joinUnits(list));

  const pieces: { overlap: Unit[]; fresh: Unit[] }[] = [];
  let overlap: Unit[] = [];
  let fresh: Unit[] = [];

  for (const unit of units.flatMap((u) => breakUp(u, target))) {
    if (fresh.length && size([...overlap, ...fresh, unit]) > target) {
      pieces.push({ overlap, fresh });
      overlap = overlapFrom(fresh, options.overlapTokens);
      fresh = [];
    }
    // Drop the overlap rather than exceed the maximum.
    if (!fresh.length && size([...overlap, unit]) > max) overlap = [];
    fresh.push(unit);
  }
  if (fresh.length) pieces.push({ overlap, fresh });

  // Fold a tiny last piece into the one before, if it fits.
  const last = pieces.at(-1);
  const previous = pieces.at(-2);
  if (last && previous && size(last.fresh) < options.minTokens) {
    const merged = [...previous.overlap, ...previous.fresh, ...last.fresh];
    if (size(merged) <= max) {
      previous.fresh.push(...last.fresh);
      pieces.pop();
    }
  }
  return pieces.map((piece) => [...piece.overlap, ...piece.fresh]);
}
