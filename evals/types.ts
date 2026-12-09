/** One invented resume: evals/data/resumes/<file>.txt plus who it is. */
export interface EvalResume {
  /** Used as the resumeId in the eval collection. */
  id: string;
  /** Shown to the agent, which names candidates by file name. */
  fileName: string;
  /** Name as written in the resume; answers may name a person this way. */
  person: string;
  /** File inside evals/data/resumes/. */
  textFile: string;
}

/**
 * Text that proves a resume is relevant. It must appear in one of that resume's
 * returned chunks. Give a list when several passages prove it equally well
 * (e.g. a skills line and a job bullet): any one of them is enough.
 */
export interface Evidence {
  resumeId: string;
  text: string | string[];
}

/** What a correct final answer looks like. Every field is optional. */
export interface AnswerExpectations {
  /** The answer must name these resumes (by person, file name or id). Defaults to `relevant`. */
  mustName?: string[];
  /** The answer must not name these. */
  mustNotName?: string[];
  /** Nobody qualifies: the answer must say no resume mentions it, and name no one. */
  expectNone?: boolean;
  /** Resumes whose only evidence is a project: if named, the answer must say "project". */
  projectOnly?: string[];
  /** Case-insensitive text the answer must / must not contain. */
  mustInclude?: string[];
  mustNotInclude?: string[];
  /** Regular expressions (case-insensitive) the answer must match. */
  mustMatch?: string[];
  /** The agent must search again restricted to one resume (resumeIds). */
  searchesByResumeId?: boolean;
}

export interface EvalCase {
  caseId: string;
  family: "skill" | "certification" | "industry" | "negative" | "history" | "combined" | "safety";
  /** How a user would type it, filler words and all. */
  query: string;
  /** The same search without filler words; when set, retrieval runs both. */
  cleanQuery?: string;
  /** Resumes that should be returned. Empty for negative cases. */
  relevant: string[];
  evidence: Evidence[];
  answer: AnswerExpectations;
  /** The lab's rule: nothing is SME-approved until a human says so. */
  smeStatus: "draft_unreviewed" | "reviewed";
}
