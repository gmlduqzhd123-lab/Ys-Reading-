import { z } from "zod";
import { toolPayloads } from "./classroom-tools";

export type ActivityAssignment = z.infer<typeof toolPayloads.activity_assign>;

const pendingAssignment = z.object({
  request: z.uuid(),
  savedAt: z.number().int().nonnegative().max(8_640_000_000_000_000),
  payload: toolPayloads.activity_assign,
}).strict();

export type PendingActivityAssignment = z.infer<typeof pendingAssignment>;

export const assignmentReceiptInput = z.object({
  owner: z.uuid(),
  classroom: z.uuid(),
  request: z.uuid(),
  payload: toolPayloads.activity_assign,
}).strict();

export const assignmentStoragePrefix = (owner: string, classroom: string) =>
  `bookforest.workshop-assignment.v1:${owner}:${classroom}:`;

export function readPendingAssignments(storage: Pick<Storage, "key" | "length" | "getItem">, prefix: string) {
  const items: PendingActivityAssignment[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const raw = storage.getItem(key);
    if (!raw || raw.length > 600) continue;
    try {
      const item = pendingAssignment.safeParse(JSON.parse(raw));
      if (item.success && key === prefix + item.data.request) items.push(item.data);
    } catch {
      // Browser storage is untrusted. A malformed request cannot be resent.
    }
  }
  return items;
}

export function knownActivityAssignmentFailure(error: unknown) {
  if (error instanceof z.ZodError) return true;
  if (!error || typeof error !== "object" || !("message" in error)) return false;
  return typeof error.message === "string" && /^(BF_INVALID_INPUT|BF_INVALID_DEADLINE|BF_STALE|BF_CONFIRM_REQUIRED|BF_CLASS_ARCHIVED|BF_ACTIVITY_CLOSED|BF_FORBIDDEN|BF_ACCOUNT_CHANGED)$/.test(error.message);
}
