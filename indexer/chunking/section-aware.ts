import { detectWithRules, headingSection, isBullet } from "./rules";
import { joinUnits, splitUnits, toUnits, type SourceLine } from "./split";
import { countTokens } from "./tokens";
import type {
  BlockStart,
  ChunkDraft,
  ChunkingOptions,
  ChunkingStrategy,
  DetectStructure,
  EntryDetails,
  ParsedPage,
  Section,
  StructureSource,
} from "./types";

interface Block extends BlockStart {
  lines: SourceLine[];
  sectionHeading: string | null;
}

const DETAIL_KEYS = [
  "companyName",
  "designation",
  "employmentDates",
  "projectName",
] as const;

/** Which details mean something in which section. */
const SECTION_DETAILS: Partial<Record<Section, readonly string[]>> = {
  experience: ["companyName", "designation", "employmentDates"],
  projects: ["projectName"],
};

const NO_DETAILS: EntryDetails = {
  companyName: null,
  designation: null,
  employmentDates: null,
  projectName: null,
};

/**
 * A line that is exactly a known heading always starts its section, even if the
 * model missed or mislabelled it. The exception is a sub-heading inside a job or
 * project ("Achievements", "Technologies"), unless written in capitals.
 */
function withKnownHeadings(
  lines: string[],
  starts: BlockStart[],
): BlockStart[] {
  const byLine = new Map(starts.map((start) => [start.startLine, start]));
  let current: Section = "other";
  lines.forEach((line, i) => {
    const start = byLine.get(i);
    const heading = headingSection(line);
    if (heading) {
      const subHeading =
        (current === "experience" || current === "projects") &&
        (heading === "other" || heading === "skills") &&
        line !== line.toUpperCase();
      if (!subHeading) {
        byLine.set(i, {
          ...(start?.section === heading ? start : NO_DETAILS),
          startLine: i,
          section: heading,
          startsWithHeading: true,
        });
      }
    }
    current = byLine.get(i)?.section ?? current;
  });
  return [...byLine.values()];
}

/** For comparing a value with resume text despite line breaks and dash styles. */
const normalize = (text: string) =>
  text.toLowerCase().replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();

const textOf = (lines: SourceLine[]) => lines.map((l) => l.text).join("\n");

/** Turns block starts into blocks that together cover every line exactly once. */
function toBlocks(lines: SourceLine[], starts: BlockStart[]): Block[] {
  const sorted = [...starts]
    .filter(
      (s) => Number.isInteger(s.startLine) && s.startLine >= 0 && s.startLine < lines.length,
    )
    .sort((a, b) => a.startLine - b.startLine)
    .filter((s, i, all) => s.startLine !== all[i - 1]?.startLine);
  if (!sorted.length) throw new Error("No usable blocks.");

  if (sorted[0].startLine > 0) {
    sorted.unshift({
      ...NO_DETAILS,
      startLine: 0,
      section: "other",
      startsWithHeading: false,
    });
  }

  const headings = new Map<Section, string>();
  return sorted.map((start, i) => {
    const own = lines.slice(start.startLine, sorted[i + 1]?.startLine);
    if (start.startsWithHeading && own[0].text.trim()) {
      headings.set(start.section, own[0].text.trim());
    }
    return {
      ...start,
      lines: own,
      sectionHeading: headings.get(start.section) ?? null,
    };
  });
}

/**
 * Keeps a detail only if the resume actually says it, so nothing is made up.
 * It may appear earlier in the same section (several roles at one company).
 */
function verifyDetails(blocks: Block[]): Block[] {
  let section: Section | null = null;
  let sectionText = "";
  return blocks.map((block) => {
    if (block.section !== section) {
      section = block.section;
      sectionText = "";
    }
    sectionText += `\n${textOf(block.lines)}`;
    const haystack = normalize(sectionText);
    const checked = { ...block };
    const relevant = SECTION_DETAILS[block.section] ?? [];
    for (const key of DETAIL_KEYS) {
      const value = relevant.includes(key) ? block[key]?.trim() : undefined;
      checked[key] =
        value && haystack.includes(normalize(value)) ? value : null;
    }
    return checked;
  });
}

const isHeadingOnly = (block: Block) => {
  const text = block.lines.filter((l) => l.text.trim());
  return (
    text.length <= 2 &&
    text.every(
      (l, i) => headingSection(l.text) || (i === 0 && block.startsWithHeading),
    ) &&
    !DETAIL_KEYS.some((key) => block[key])
  );
};

/** A lone heading ("WORK EXPERIENCE") goes with the block that follows it. */
function attachHeadings(blocks: Block[]): Block[] {
  const result: Block[] = [];
  let pending: SourceLine[] = [];
  for (const block of blocks) {
    if (isHeadingOnly(block)) {
      pending.push(...block.lines);
      continue;
    }
    result.push({
      ...block,
      lines: [...pending, ...block.lines],
      sectionHeading: block.sectionHeading,
    });
    pending = [];
  }
  if (pending.length) {
    const last = result.at(-1);
    if (last) last.lines.push(...pending);
    else result.push({ ...blocks[0], lines: pending });
  }
  return result;
}

/**
 * Joins neighbours of the same section: summary and skills stay together, and
 * tiny records join a neighbour. Jobs and projects are never combined.
 */
function mergeNeighbours(blocks: Block[], options: ChunkingOptions): Block[] {
  const result: Block[] = [];
  for (const block of blocks) {
    const previous = result.at(-1);
    const { section } = block;
    if (
      previous?.section === section &&
      section !== "experience" &&
      section !== "projects"
    ) {
      const size = (b: Block) => countTokens(textOf(b.lines));
      const together = countTokens(textOf([...previous.lines, ...block.lines]));
      const related = section === "summary" || section === "skills";
      const tiny =
        size(previous) < options.minTokens || size(block) < options.minTokens;
      if (together <= options.targetTokens && (related || tiny)) {
        previous.lines = [...previous.lines, ...block.lines];
        continue;
      }
    }
    result.push({ ...block });
  }
  return result;
}

const LABELS: Partial<Record<Section, string>> = {
  experience: "Experience",
  projects: "Project",
};

/** One line saying which job or project a piece belongs to. */
function contextFor(block: Block): string {
  const label = LABELS[block.section];
  if (!label) return block.sectionHeading ?? "";

  const details = [
    block.projectName,
    block.companyName,
    block.designation,
    block.employmentDates,
  ].filter(Boolean);
  if (block.companyName || block.designation || block.projectName) {
    return `${label}: ${details.join(" | ")}`;
  }
  // No verified names: repeat the entry's own opening lines instead.
  return block.lines
    .map((l) => l.text.trim())
    .filter((t) => t && !headingSection(t) && !isBullet(t) && t.length <= 90)
    .slice(0, 2)
    .join("\n");
}

function pageNumbers(pages: (number | null)[]): number[] | null {
  const numbers = [...new Set(pages.filter((p): p is number => p !== null))];
  return numbers.length ? numbers.sort((a, b) => a - b) : null;
}

function chunkBlock(
  block: Block,
  options: ChunkingOptions,
  structureSource: StructureSource,
): ChunkDraft[] {
  const units = toUnits(block.lines);
  if (!units.length) return [];

  const context = contextFor(block);
  const reserved = context ? countTokens(context) + 1 : 0;
  const whole = textOf(block.lines).trim();
  const pieces =
    countTokens(whole) + reserved <= options.maxTokens
      ? [{ text: whole, pages: block.lines.map((l) => l.page) }]
      : splitUnits(units, options, reserved).map((piece) => ({
          text: joinUnits(piece),
          pages: piece.flatMap((unit) => unit.pages),
        }));

  const details = Object.fromEntries(
    DETAIL_KEYS.map((key) => [key, block[key]]),
  ) as unknown as EntryDetails;
  const named = [block.companyName, block.designation, block.projectName];

  return pieces.map(({ text, pages }, i) => {
    // Continuations need the context, and so does a first piece that doesn't
    // itself name its company or role.
    const unnamed = named.some(
      (value) => value && !normalize(text).includes(normalize(value)),
    );
    const prefix = context && (i > 0 || unnamed) ? `${context}\n` : "";
    return {
      ...details,
      text: prefix + text,
      section: block.section,
      sectionHeading: block.sectionHeading,
      pageNumbers: pageNumbers(pages),
      structureSource,
    };
  });
}

function toLines(pages: ParsedPage[]): SourceLine[] {
  return pages.flatMap(({ pageNumber, text }) =>
    text.split("\n").map((line) => ({ text: line, page: pageNumber })),
  );
}

/**
 * Chunks by section and by job or project. detect finds where those begin;
 * heading and date rules take over if it is absent or fails.
 */
export function createSectionAwareStrategy(
  detect?: DetectStructure,
): ChunkingStrategy {
  return async (pages, options) => {
    const lines = toLines(pages);
    if (!lines.some((l) => l.text.trim())) return [];
    const texts = lines.map((l) => l.text);

    let source: StructureSource = "rules";
    let blocks: Block[] | undefined;
    if (detect) {
      try {
        const found = await detect(texts);
        if (!found.length) throw new Error("No blocks returned.");
        blocks = toBlocks(lines, withKnownHeadings(texts, found));
        source = "llm";
      } catch (error) {
        console.warn(
          "[chunking] structure detection failed, using rules:",
          error instanceof Error ? error.message : error,
        );
      }
    }
    blocks ??= toBlocks(lines, detectWithRules(texts));

    const merged = mergeNeighbours(
      attachHeadings(verifyDetails(blocks)),
      options,
    );
    const chunks = merged.flatMap((b) => chunkBlock(b, options, source));

    const seen = new Set<string>();
    return chunks.filter((chunk) => {
      const key = `${chunk.section}\n${normalize(chunk.text)}`;
      return !seen.has(key) && seen.add(key);
    });
  };
}
