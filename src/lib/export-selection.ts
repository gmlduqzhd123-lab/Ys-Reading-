import { z } from "zod";

const lifetime = 15 * 60 * 1000;
export const exportSelectionLimit = 100;
const exportKinds = ["reading", "writing", "drafts"] as const;
export type ExportKind = (typeof exportKinds)[number];

export function exportKind(value: unknown, teacher: boolean): ExportKind {
  if (value === "writing" || (value === "drafts" && !teacher)) return value;
  return "reading";
}

const snapshot = z.object({
  kind: z.enum(exportKinds),
  role: z.enum(["teacher", "student"]).optional(),
  title: z.string().max(100),
  ids: z.array(z.uuid()).max(exportSelectionLimit),
  savedAt: z.number().int(),
}).strict();
const returnScope = z.object({
  classroom: z.union([z.uuid(), z.literal("")]),
  page: z.number().int().min(1).max(10000),
  kind: z.enum(exportKinds),
  savedAt: z.number().int(),
}).strict();

export function exportSelectionKey(owner: string, classroom: string, legacyPage?: number) {
  return legacyPage === undefined
    ? `bookforest:export-selection:${owner}:${classroom}`
    : `bookforest:google-export:${owner}:${classroom}:${legacyPage}`;
}

export function exportReturnKey(owner: string) {
  return `bookforest:export-return:${owner}`;
}

function readRecent<T extends { savedAt: number }>(schema: z.ZodType<T>, raw: string | null, now: number) {
  if (!raw || raw.length > 8000) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.savedAt > now || now - parsed.data.savedAt > lifetime) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function readExportSelection(raw: string | null, now: number) {
  return readRecent(snapshot, raw, now);
}

export function readExportReturn(raw: string | null, now: number) {
  return readRecent(returnScope, raw, now);
}
