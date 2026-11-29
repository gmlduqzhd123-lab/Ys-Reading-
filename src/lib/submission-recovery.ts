import { z } from "zod";

export const submissionRecoveryPrefix = "bookforest.submission-recovery:";
export const submissionRecoveryKey = (actor: string, assignment: string) =>
  submissionRecoveryPrefix + actor + ":" + assignment;

const schema = z.object({
  requestId: z.uuid(),
  revision: z.number().int().nonnegative(),
  savedAt: z.number().int().nonnegative(),
}).strict();

export type PendingSubmission = z.infer<typeof schema>;

export function readPendingSubmission(raw: string | null, now = Date.now()) {
  if (!raw || raw.length > 300) return null;
  try {
    const result = schema.safeParse(JSON.parse(raw));
    if (result.success && result.data.savedAt <= now && now - result.data.savedAt < 24 * 60 * 60 * 1000)
      return result.data;
  } catch {}
  return null;
}
