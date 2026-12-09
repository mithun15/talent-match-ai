import * as z from "zod";
import { NonRetryableError } from "./errors";

/** Mirrors ResumeUploadedEvent in nest-backend/src/resume/resume.service.ts. */
export const resumeUploadedSchema = z.object({
  eventId: z.string(),
  type: z.literal("resume.uploaded"),
  version: z.literal(1),
  occurredAt: z.string(),
  resume: z.object({
    id: z.string().min(1),
    // Not sent by the upload API yet: it has no notion of a candidate.
    candidateId: z.string().min(1).optional(),
    bucket: z.string().min(1),
    key: z.string().min(1),
    originalName: z.string(),
    mimeType: z.string(),
    size: z.number(),
  }),
});

export type ResumeUploadedEvent = z.infer<typeof resumeUploadedSchema>;

export function parseEvent(raw: string): ResumeUploadedEvent {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new NonRetryableError("Message is not valid JSON.");
  }
  const result = resumeUploadedSchema.safeParse(json);
  if (!result.success) {
    throw new NonRetryableError(
      `Invalid resume.uploaded event: ${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}
