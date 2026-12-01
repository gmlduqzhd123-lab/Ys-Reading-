import { z } from "zod";
import { submissionRecoveryPrefix } from "./submission-recovery";

const baseVersion = z.number().int().min(0).max(2_147_483_646);
const pending = z.object({
  request: z.uuid(),
  baseVersion,
  savedAt: z.number().int().nonnegative(),
}).strict();
const lifetime = 24 * 60 * 60 * 1000;

export type PendingWorkshopSubmission = z.infer<typeof pending>;
export const workshopSubmissionIdentity = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
});
export const workshopSubmissionReceipt = workshopSubmissionIdentity.extend({
  createdAt: z.iso.datetime({ offset: true }),
}).nullable();
export const workshopSubmissionReceiptInput = z.object({
  owner: z.uuid(),
  classroom: z.uuid(),
  activity: z.uuid(),
  request: z.uuid(),
  baseVersion,
}).strict();

export const workshopSubmissionPrefix = (owner: string, classroom: string, activity: string) =>
  `${submissionRecoveryPrefix}workshop-v1:${owner}:${classroom}:${activity}:`;

export function readWorkshopSubmission(raw: string | null, now = Date.now()) {
  if (!raw || raw.length > 250) return null;
  try {
    const item = pending.safeParse(JSON.parse(raw));
    if (item.success && item.data.savedAt <= now && now - item.data.savedAt < lifetime)
      return item.data;
  } catch {}
  return null;
}

export function readWorkshopSubmissions(storage: Pick<Storage, "key" | "length" | "getItem">, prefix: string) {
  const items: PendingWorkshopSubmission[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const item = readWorkshopSubmission(storage.getItem(key));
    if (item && key === prefix + item.baseVersion) items.push(item);
  }
  return items;
}
