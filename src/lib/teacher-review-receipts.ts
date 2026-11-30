import { z } from "zod";

const prefix = (owner: string) => "bookforest.review-receipt:" + owner + ":";
export const reviewReceiptEvent = "bookforest:review-receipt";
const lifetime = 24 * 60 * 60 * 1000;
const reviewed = z.number().int().min(1).max(20);
const pendingReview = z.object({ count: reviewed, savedAt: z.number().int().nonnegative() }).strict();
export const reviewReceiptResponse = z.object({
  receipt: z.object({ reviewed, recordedAt: z.iso.datetime({ offset: true }) }).nullable(),
});

export function isReviewReceiptStorageKey(owner: string, key: string | null) {
  return key === null || key.startsWith(prefix(owner));
}

export function readReviewRequests(owner: string) {
  const start = prefix(owner), now = Date.now();
  try {
    return Object.keys(localStorage).flatMap(key => {
      if (!key.startsWith(start)) return [];
      const requestId = key.slice(start.length), raw = localStorage.getItem(key);
      if (!z.uuid().safeParse(requestId).success || !raw || raw.length > 150) return [];
      try {
        const result = pendingReview.safeParse(JSON.parse(raw));
        if (!result.success || result.data.savedAt > now || now - result.data.savedAt >= lifetime) {
          localStorage.removeItem(key);
          return [];
        }
        return [{ requestId, ...result.data }];
      } catch {
        return [];
      }
    }).sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export function rememberReviewRequest(owner: string, requestId: string, count: number) {
  try {
    const key = prefix(owner) + requestId;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ count, savedAt: Date.now() }));
    for (const item of readReviewRequests(owner).slice(20))
      localStorage.removeItem(prefix(owner) + item.requestId);
    window.dispatchEvent(new Event(reviewReceiptEvent));
    return true;
  } catch {
    return false;
  }
}

export function forgetReviewRequest(owner: string, requestId: string) {
  try {
    localStorage.removeItem(prefix(owner) + requestId);
    window.dispatchEvent(new Event(reviewReceiptEvent));
  } catch {}
}
