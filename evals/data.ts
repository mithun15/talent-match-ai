import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvalCase, EvalResume } from "./types";

const dir = join(__dirname, "data");
const json = <T>(file: string): T => JSON.parse(readFileSync(join(dir, file), "utf8")) as T;

export const resumes = json<EvalResume[]>("resumes.json");
export const cases = json<EvalCase[]>("cases.json");
export const resumeText = (resume: EvalResume): string =>
  readFileSync(join(dir, "resumes", resume.textFile), "utf8");
