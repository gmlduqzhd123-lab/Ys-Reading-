import { z } from "zod";
import { getPersonalDraftVault, personalReceiptScope } from "./personal-draft-vault";
import { readPendingSubmission, type PendingSubmission } from "./submission-recovery";

export type PersonalSubmissionCheck = { assignment: string; marker: PendingSubmission };
const context = {};
const maxChecks = 20;

async function load(owner: string) {
  const vault = getPersonalDraftVault();
  if (!vault.isUnlocked(owner)) return null;
  const entry = await vault.load(owner, personalReceiptScope, context);
  const raw = entry?.payload.items;
  const checks = Array.isArray(raw) ? (raw as PersonalSubmissionCheck[]).slice(0, maxChecks).flatMap(item => {
    if (!item || !z.uuid().safeParse(item.assignment).success) return [];
    const marker = readPendingSubmission(JSON.stringify(item.marker) ?? null);
    return marker ? [{ assignment: item.assignment, marker }] : [];
  }) : [];
  return { vault, id: entry?.id ?? null, checks };
}

export async function readPersonalSubmissionChecks(owner: string) {
  return (await load(owner))?.checks ?? [];
}

export async function savePersonalSubmissionCheck(
  owner: string, assignment: string, marker: PendingSubmission | null, acceptedRequest?: string,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await load(owner);
    if (!existing) return;
    const { vault, id, checks } = existing;
    const previous = checks.find(item => item.assignment === assignment)?.marker;
    if (marker ? previous && previous.savedAt > marker.savedAt : previous?.requestId !== acceptedRequest) return;
    const keep = checks.filter(item => item.assignment !== assignment);
    const items = marker ? [{ assignment, marker }, ...keep].slice(0, maxChecks) : keep;
    try {
      if (!items.length) {
        if (id) await vault.remove(owner, personalReceiptScope, context, id);
      } else await vault.save(owner, personalReceiptScope, context, { items }, id);
      return;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "LOCAL_DRAFT_CONFLICT" || attempt === 2) throw error;
    }
  }
}
