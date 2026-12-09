export const SECTIONS = [
  "summary",
  "skills",
  "experience",
  "projects",
  "education",
  "certifications",
  "other", // contact details, awards and anything else, so nothing is dropped
] as const;

export type Section = (typeof SECTIONS)[number];

/** Text of one page. pageNumber is null for formats without pages (DOCX). */
export interface ParsedPage {
  pageNumber: number | null;
  text: string;
}

/** Values exactly as written in the resume; null when it doesn't say. */
export interface EntryDetails {
  companyName: string | null;
  designation: string | null;
  employmentDates: string | null;
  projectName: string | null;
}

/**
 * Where one logical block begins: a section, or one job or project within it.
 * A block runs until the next one starts, so blocks can't drop or repeat lines.
 */
export interface BlockStart extends EntryDetails {
  startLine: number;
  section: Section;
  /** The block's first line is the section's heading. */
  startsWithHeading: boolean;
}

export type DetectStructure = (lines: string[]) => Promise<BlockStart[]>;

export type StructureSource = "llm" | "rules";

export interface ChunkDraft extends EntryDetails {
  text: string;
  section: Section;
  sectionHeading: string | null;
  pageNumbers: number[] | null;
  structureSource: StructureSource;
}

/** All sizes are in tokens. */
export interface ChunkingOptions {
  /** Long blocks are split into pieces of up to this size. */
  targetTokens: number;
  /** Blocks up to this size stay whole; no chunk should exceed it. */
  maxTokens: number;
  overlapTokens: number;
  minTokens: number;
}

export type ChunkingStrategy = (
  pages: ParsedPage[],
  options: ChunkingOptions,
) => Promise<ChunkDraft[]>;
