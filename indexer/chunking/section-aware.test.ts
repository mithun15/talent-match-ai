import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSectionAwareStrategy } from "./section-aware";
import { countTokens } from "./tokens";
import type {
  BlockStart,
  ChunkDraft,
  ChunkingOptions,
  ParsedPage,
  Section,
} from "./types";

const DEFAULTS: ChunkingOptions = {
  targetTokens: 400,
  maxTokens: 500,
  overlapTokens: 50,
  minTokens: 50,
};
// Small sizes make splitting easy to exercise.
const SMALL: ChunkingOptions = {
  targetTokens: 80,
  maxTokens: 100,
  overlapTokens: 25,
  minTokens: 20,
};

const page = (text: string, pageNumber: number | null = 1): ParsedPage => ({
  pageNumber,
  text,
});

const byRules = (text: string, options = DEFAULTS) =>
  createSectionAwareStrategy()([page(text)], options);

/** A detector that returns what a model might, to test the rest in isolation. */
const detecting = (
  blocks: (Partial<BlockStart> & { startLine: number; section: Section })[],
) =>
  createSectionAwareStrategy(async () =>
    blocks.map((block) => ({
      startsWithHeading: false,
      companyName: null,
      designation: null,
      employmentDates: null,
      projectName: null,
      ...block,
    })),
  );

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** Every non-blank source line must survive in some chunk, and none be empty. */
function assertNothingLost(source: string, chunks: ChunkDraft[]) {
  const all = squash(chunks.map((c) => c.text).join("\n"));
  for (const line of source.split("\n").filter((l) => l.trim())) {
    assert.ok(all.includes(squash(line)), `lost: ${line}`);
  }
  assert.ok(chunks.every((c) => c.text.trim()), "empty chunk");
}

function assertWithinMax(chunks: ChunkDraft[], options: ChunkingOptions) {
  for (const chunk of chunks) {
    assert.ok(
      countTokens(chunk.text) <= options.maxTokens,
      `${countTokens(chunk.text)} tokens: ${chunk.text.slice(0, 60)}`,
    );
  }
}

const sections = (chunks: ChunkDraft[]) => chunks.map((c) => c.section);

const bullets = (topic: string, count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      `• ${topic} task number ${i + 1} improved the reporting pipeline for the finance team.`,
  ).join("\n");

const RESUME = `Jane Doe
jane@example.com

PROFESSIONAL SUMMARY
Data engineer with six years of experience building pipelines.

TECHNICAL SKILLS
Languages: Python, SQL
Cloud: AWS, Azure Blob Storage

PROFESSIONAL EXPERIENCE
Data Engineer - Acme Corp Jan 2022 - Present
• Built ingestion pipelines in Python.
• Cut AWS costs by 30%.
Analyst - Globex Jun 2019 - Dec 2021
• Automated monthly reports.

PROJECTS
Churn Predictor
• Trained a model with scikit-learn.
Sales Dashboard
• Built dashboards in Power BI.

EDUCATION
B.E. Computer Science, Anna University, 2015 - 2019

CERTIFICATIONS
AWS Certified Solutions Architect`;

describe("section-aware chunking", () => {
  it("1. chunks a resume with all standard sections", async () => {
    const chunks = await byRules(RESUME);

    assert.deepEqual(sections(chunks), [
      "other",
      "summary",
      "skills",
      "experience",
      "experience",
      "projects",
      "projects",
      "education",
      "certifications",
    ]);
    assert.equal(chunks[1].sectionHeading, "PROFESSIONAL SUMMARY");
    assert.ok(chunks[2].text.includes("Azure Blob Storage"));
    assert.deepEqual(chunks[0].pageNumbers, [1]);
    assertNothingLost(RESUME, chunks);
  });

  it("2. handles missing sections", async () => {
    const text = "John Roe\n\nSKILLS\nJava, Spring Boot\n\nEDUCATION\nB.Sc. Physics";
    const chunks = await byRules(text);

    assert.deepEqual(sections(chunks), ["other", "skills", "education"]);
    assertNothingLost(text, chunks);
  });

  it("3. keeps each employment entry in its own chunk", async () => {
    const chunks = (await byRules(RESUME)).filter(
      (c) => c.section === "experience",
    );

    assert.equal(chunks.length, 2);
    assert.ok(chunks[0].text.includes("Acme Corp"));
    assert.ok(!chunks[0].text.includes("Globex"));
    assert.equal(chunks[0].employmentDates, "Jan 2022 - Present");
    assert.equal(chunks[1].employmentDates, "Jun 2019 - Dec 2021");
  });

  it("3b. starts an entry at a company name written above its dates", async () => {
    const text = `Work Experience
ICICI Lombard
06/2024 – Present | Mumbai
• Built APIs.
Pentation Analytics
08/2023 – 05/2024 | Mumbai
• Segmented risk.`;
    const chunks = await byRules(text);

    assert.equal(chunks.length, 2);
    assert.ok(chunks[1].text.startsWith("Pentation Analytics"));
    assert.equal(chunks[0].companyName, null);
  });

  it("4. splits a long employment entry and keeps its context", async () => {
    const text = `EXPERIENCE\nData Engineer - Acme Corp Jan 2022 - Present\n${bullets("Pipeline", 20)}`;
    const strategy = detecting([
      {
        startLine: 0,
        section: "experience",
        startsWithHeading: true,
        companyName: "Acme Corp",
        designation: "Data Engineer",
        employmentDates: "Jan 2022 - Present",
      },
    ]);
    const chunks = await strategy([page(text)], SMALL);

    assert.ok(chunks.length > 3);
    for (const chunk of chunks) {
      assert.equal(chunk.companyName, "Acme Corp");
      assert.equal(chunk.designation, "Data Engineer");
      assert.equal(chunk.employmentDates, "Jan 2022 - Present");
      assert.ok(chunk.text.includes("Acme Corp"));
    }
    assert.ok(
      chunks[1].text.startsWith(
        "Experience: Acme Corp | Data Engineer | Jan 2022 - Present\n",
      ),
    );
    // Overlap: a whole bullet from the end of one piece opens the next.
    const repeated = chunks[0].text.split("\n").at(-1)!;
    assert.ok(chunks[1].text.includes(repeated));
    // Bullets are never cut.
    for (const chunk of chunks) {
      for (const line of chunk.text.split("\n").filter((l) => l.startsWith("•"))) {
        assert.ok(line.endsWith("finance team."), `cut bullet: ${line}`);
      }
    }
    assertWithinMax(chunks, SMALL);
    assertNothingLost(text, chunks);
  });

  it("5. keeps multiple projects apart, with no overlap between them", async () => {
    const chunks = (await byRules(RESUME)).filter(
      (c) => c.section === "projects",
    );

    assert.equal(chunks.length, 2);
    assert.ok(chunks[0].text.includes("scikit-learn"));
    assert.ok(!chunks[0].text.includes("Power BI"));
    assert.ok(!chunks[1].text.includes("scikit-learn"));
  });

  it("6. keeps a short summary as one chunk", async () => {
    const chunks = await byRules("SUMMARY\nQA engineer.");

    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].text, "SUMMARY\nQA engineer.");
    assert.equal(chunks[0].section, "summary");
  });

  it("7. splits a large skills section without cutting names", async () => {
    const names = Array.from({ length: 90 }, (_, i) => `Azure Blob Storage ${i}`);
    const text = `TECHNICAL SKILLS\n${names.join(", ")}`;
    const chunks = await byRules(text, SMALL);

    assert.ok(chunks.length > 1);
    const all = chunks.map((c) => c.text).join("\n");
    for (const name of names) assert.ok(all.includes(name), `cut: ${name}`);
    assert.ok(chunks.every((c) => c.section === "skills"));
    assertWithinMax(chunks, SMALL);
  });

  it("8. recognises inconsistent headings", async () => {
    const text = `Profile Summary
Analyst.

TECH STACK:
Python

Employment History
Analyst, Initech 2020 - 2022
• Reports.

Annexure (Projects)
Forecasting 2021 - 2022
• Demand model.`;
    const chunks = await byRules(text);

    assert.deepEqual(sections(chunks), [
      "summary",
      "skills",
      "experience",
      "projects",
    ]);
    assertNothingLost(text, chunks);
  });

  it("9. leaves missing company or designation empty, never invented", async () => {
    const text = "EXPERIENCE\nConsultant 2020 - 2022\n• Advised clients.";
    const strategy = detecting([
      {
        startLine: 0,
        section: "experience",
        startsWithHeading: true,
        designation: "Consultant",
        companyName: "Deloitte", // not in the resume
        employmentDates: "2020 - 2022",
      },
    ]);
    const [chunk] = await strategy([page(text)], DEFAULTS);

    assert.equal(chunk.companyName, null);
    assert.equal(chunk.designation, "Consultant");
    assert.ok(!chunk.text.includes("Deloitte"));
  });

  it("10. returns nothing for empty text and copes with malformed text", async () => {
    assert.deepEqual(await byRules(""), []);
    assert.deepEqual(await byRules("  \n\n \t "), []);
    assert.deepEqual(await createSectionAwareStrategy()([], DEFAULTS), []);

    const junk = `§§§ ${"x".repeat(3000)} <|endoftext|>\n2020\n•`;
    const chunks = await byRules(junk, SMALL);
    assert.ok(chunks.length > 0);
    assertNothingLost(junk, chunks);
  });

  it("falls back to rules when detection fails", async () => {
    const strategy = createSectionAwareStrategy(async () => {
      throw new Error("model unavailable");
    });
    const chunks = await strategy([page(RESUME)], DEFAULTS);

    assert.ok(chunks.every((c) => c.structureSource === "rules"));
    assertNothingLost(RESUME, chunks);
  });

  it("covers every line even if the model skips the top", async () => {
    const strategy = detecting([{ startLine: 3, section: "summary" }]);
    const chunks = await strategy([page(RESUME)], DEFAULTS);

    assert.ok(chunks.every((c) => c.structureSource === "llm"));
    assertNothingLost(RESUME, chunks);
  });

  it("starts a section at a known heading the model missed", async () => {
    const text = `EDUCATION
B.E. Computer Science
TECHNICAL SKILLS
Python, SQL
CAREER ACHIEVEMENTS
Improved forecasting accuracy.`;
    const strategy = detecting([{ startLine: 0, section: "education" }]);
    const chunks = await strategy([page(text)], DEFAULTS);

    assert.deepEqual(sections(chunks), ["education", "skills", "other"]);
    assertNothingLost(text, chunks);
  });

  it("keeps a sub-heading inside a job with that job", async () => {
    const text = `EXPERIENCE
Analyst - Globex 2019 - 2021
Achievements
• Automated reports.`;
    const strategy = detecting([
      { startLine: 0, section: "experience", startsWithHeading: true },
    ]);
    const chunks = await strategy([page(text)], DEFAULTS);

    assert.deepEqual(sections(chunks), ["experience"]);
  });

  it("gives job details only to jobs", async () => {
    const strategy = detecting([
      {
        startLine: 0,
        section: "education",
        startsWithHeading: true,
        companyName: "Anna University",
        designation: "B.E.",
      },
    ]);
    const [chunk] = await strategy(
      [page("EDUCATION\nB.E., Anna University")],
      DEFAULTS,
    );

    assert.equal(chunk.companyName, null);
    assert.equal(chunk.designation, null);
  });

  it("records the pages each chunk came from", async () => {
    const strategy = createSectionAwareStrategy();
    const chunks = await strategy(
      [page("SUMMARY\nEngineer.", 1), page("EDUCATION\nB.E.", 2)],
      DEFAULTS,
    );
    assert.deepEqual(
      chunks.map((c) => c.pageNumbers),
      [[1], [2]],
    );

    const docx = await strategy([page("SUMMARY\nEngineer.", null)], DEFAULTS);
    assert.equal(docx[0].pageNumbers, null);
  });
});
