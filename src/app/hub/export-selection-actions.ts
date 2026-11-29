"use server";

import { z } from "zod";
import { accountReady } from "@/lib/account-access";
import { getCurrentProfile } from "@/lib/auth";
import { readExportRecords } from "@/lib/export-records";
import { readExportSelection } from "@/lib/export-selection";

export async function restoreExportSelection(owner: string, classroom: string, raw: string) {
  const profile = await getCurrentProfile();
  if (!accountReady(profile) || profile.id !== owner ||
    (profile.role === "student" && profile.consent_status !== "verified"))
    return { status: "unavailable" } as const;
  if (classroom && !z.uuid().safeParse(classroom).success) return null;
  const saved = readExportSelection(raw, Date.now());
  if (!saved || (saved.role && saved.role !== profile.role) ||
    (saved.kind === "drafts" && profile.role !== "student")) return null;
  const ids = [...new Set(saved.ids)];
  const titles = new Map<string, string>();
  if (ids.length) {
    const result = await readExportRecords<{ id: string; title: string }>(
      saved.kind, ids, profile, classroom || undefined,
      saved.kind === "reading" ? "id,title:book->>title" : "id,title",
    );
    if (result.error) return { status: "unavailable" } as const;
    for (const row of result.data ?? [])
      titles.set(row.id, row.title || (saved.kind === "drafts" ? "작성 중인 글" : "제목 없는 기록"));
  }
  const records = ids.filter(id => titles.has(id)).map(id => ({ id, title: titles.get(id)! }));
  return {
    status: "restored", kind: saved.kind, title: saved.title, records, savedAt: saved.savedAt,
    omitted: records.length !== saved.ids.length,
  } as const;
}
