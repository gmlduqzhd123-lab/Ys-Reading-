import { z } from "zod";

export const submissionRecoveryPrefix = "bookforest.submission-recovery:";
export const submissionRecoveryKey = (actor: string, assignment: string) =>
  submissionRecoveryPrefix + actor + ":" + assignment;

const schema = z.object({
  requestId: z.uuid(),
  revision: z.number().int().nonnegative(),
  savedAt: z.number().int().nonnegative(),
  classroomId: z.uuid().optional(),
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

const receiptResponse = z.object({
  receipt: z.object({
    id: z.uuid(), version: z.number().int().positive(), created_at: z.iso.datetime({ offset: true }),
  }).nullable(),
});
export type SubmissionReceipt = NonNullable<z.infer<typeof receiptResponse>["receipt"]>;

export async function fetchSubmissionReceipt(actor: string, assignment: string, request: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ assignment, request });
  const timeout = AbortSignal.timeout(12000);
  const response = await fetch("/api/submission-receipt?" + query, {
    cache: "no-store",
    headers: { "x-bookforest-actor": actor },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw Error("RECEIPT_UNAVAILABLE");
  return receiptResponse.parse(await response.json()).receipt;
}
