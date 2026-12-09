// Structure detection from headings and dates. Used when the model-based
// detector fails. It fills in dates only: telling a company from a job title by
// rules would be guessing.
import type { BlockStart, Section } from "./types";

const HEADINGS: Record<Section, string[]> = {
  summary: [
    "summary", "professional summary", "profile summary", "career summary",
    "profile", "professional profile", "objective", "career objective",
    "about", "about me",
  ],
  skills: [
    "skills", "technical skills", "key skills", "skill set", "skills and tools",
    "tech stack", "technologies", "core competencies", "competencies",
    "technical expertise", "technical proficiency", "soft skills",
  ],
  experience: [
    "experience", "work experience", "professional experience", "employment",
    "employment history", "work history", "career history",
    "relevant experience", "internships", "internship",
  ],
  projects: [
    "projects", "key projects", "academic projects", "personal projects",
    "project experience", "annexure projects",
  ],
  education: [
    "education", "academics", "academic background", "academic qualifications",
    "educational qualifications", "education and qualifications",
    "relevant coursework",
  ],
  certifications: [
    "certifications", "certification", "certificates",
    "licenses and certifications", "courses and certifications",
  ],
  other: [
    "awards", "achievements", "career achievements", "accomplishments",
    "personal details", "interests", "hobbies", "publications", "declaration",
    "references", "strengths", "volunteering", "awards and achievements",
  ],
};

const SECTION_BY_HEADING = new Map(
  Object.entries(HEADINGS).flatMap(([section, names]) =>
    names.map((name) => [name, section as Section] as const),
  ),
);

/** The section a line is the heading of, or null if it isn't a heading. */
export function headingSection(line: string): Section | null {
  const name = line
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z]+/g, " ")
    .trim();
  return name && line.trim().length <= 50
    ? (SECTION_BY_HEADING.get(name) ?? null)
    : null;
}

const MONTH =
  "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const DATE = `(?:${MONTH}\\s*['’]?\\d{2,4}|\\d{1,2}/\\d{4}|(?:19|20)\\d{2})`;
const DATE_RANGE = new RegExp(
  `\\b${DATE}\\s*(?:–|—|-|\\bto\\b)\\s*(?:${DATE}|present|current|till date|now)\\b`,
  "i",
);

export const findDateRange = (line: string): string | null =>
  line.match(DATE_RANGE)?.[0] ?? null;

export const isBullet = (line: string): boolean =>
  /^\s*(?:[•●▪■◦‣·*➢►✓]|-\s|–\s|\d{1,2}[.)]\s)/.test(line);

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** A short line that could name a company, role or project. */
const isTitleLine = (line: string) =>
  line.trim().length > 0 &&
  line.trim().length <= 90 &&
  !isBullet(line) &&
  !/[.;]$/.test(line.trim()) &&
  !headingSection(line);

export function detectWithRules(lines: string[]): BlockStart[] {
  const blocks: BlockStart[] = [];
  let section: Section = "other";
  // Whether the current job or project already has a line of its own.
  let inEntry = false;

  const add = (startLine: number, extra: Partial<BlockStart> = {}) => {
    const block: BlockStart = {
      startLine,
      section,
      startsWithHeading: false,
      companyName: null,
      designation: null,
      employmentDates: null,
      projectName: null,
      ...extra,
    };
    const last = blocks.at(-1);
    if (last?.startLine === startLine) blocks[blocks.length - 1] = block;
    else blocks.push(block);
  };

  const nextText = (i: number) => lines.slice(i + 1).find((l) => l.trim()) ?? "";

  add(0);
  lines.forEach((line, i) => {
    const heading = headingSection(line);
    if (heading) {
      section = heading;
      inEntry = false;
      add(i, { startsWithHeading: true });
      return;
    }

    const dates = findDateRange(line);
    if (section === "experience" && dates && !isBullet(line)) {
      // "Company" on one line and the dates on the next belong together.
      const rest = line.replace(dates, "").replace(/[|,():–—-]/g, " ");
      const previous = lines[i - 1] ?? "";
      const titleAbove =
        wordCount(rest) <= 2 && isTitleLine(previous) && !findDateRange(previous);
      const start = titleAbove ? i - 1 : i;
      const current = blocks.at(-1)!;
      // The first job shares its block with the section heading above it.
      if (!inEntry && current.startsWithHeading && start === current.startLine + 1) {
        current.employmentDates = dates;
      } else {
        add(start, { employmentDates: dates });
      }
      inEntry = true;
      return;
    }

    if (section === "projects" && isTitleLine(line)) {
      // A title is followed by its bullets or its list of technologies.
      const next = nextText(i);
      const startsEntry =
        !!dates || isBullet(next) || /^\s*tech(nologies| stack| used)?\b/i.test(next);
      if (startsEntry && !/^\s*tech(nologies| stack| used)?\b/i.test(line)) {
        const current = blocks.at(-1)!;
        if (!inEntry && current.startsWithHeading && i === current.startLine + 1) {
          current.employmentDates = dates;
        } else {
          add(i, { employmentDates: dates });
        }
        inEntry = true;
      }
    }
  });
  return blocks;
}
