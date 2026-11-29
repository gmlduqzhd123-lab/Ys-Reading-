import { z } from "zod";
import { hubHref } from "./hub-navigation";
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      !Number.isNaN(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
  );
export const searchSchema = z
  .object({
    kind: z.enum(["", "reading", "writing", "draft"]).default(""),
    classroom: z.union([z.uuid(), z.literal("")]).default(""),
    student: z.union([z.uuid(), z.literal("")]).default(""),
    q: z.string().trim().max(100).default(""),
    from: z.union([day, z.literal("")]).default(""),
    to: z.union([day, z.literal("")]).default(""),
    dateBasis: z.enum(["read", "created"]).default("read"),
    review: z.enum(["", "pending", "confirmed"]).default(""),
    status: z
      .enum([
        "",
        "reading",
        "completed",
        "submitted",
        "revision_requested",
        "draft",
      ])
      .default(""),
    page: z.coerce.number().int().min(1).max(100000).default(1),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    path: ["to"],
    message: "시작 날짜는 끝 날짜보다 늦을 수 없어요.",
  })
  .refine(v => v.kind === "reading" || v.dateBasis === "read" && !v.review, {
    path: ["kind"], message: "날짜 기준과 확인 상태를 적용하려면 독서 기록을 골라 주세요.",
  });
export type SearchFilters = z.infer<typeof searchSchema>;
const searchFieldMessages = {
  kind: "목록에서 기록 종류를 선택해 주세요.",
  q: "검색어는 100자까지 입력할 수 있어요.",
  from: "유효한 시작 날짜를 입력해 주세요.",
  to: "유효한 끝 날짜를 입력해 주세요.",
  dateBasis: "목록에서 독서 날짜 기준을 선택해 주세요.",
  review: "목록에서 교사 확인 상태를 선택해 주세요.",
  status: "목록에서 상태를 선택해 주세요.",
};
export type SearchFieldErrors = Partial<Record<keyof typeof searchFieldMessages, string>>;

export function parseSearchForm(params: Record<string, unknown>) {
  const parsed = searchSchema.safeParse(params);
  const errors: SearchFieldErrors = {};
  if (parsed.success) return { valid: true, filters: parsed.data, errors };

  const shape = searchSchema.shape;
  const filters = searchSchema.parse({});
  for (const key of Object.keys(shape) as (keyof SearchFilters)[]) {
    const field = shape[key].safeParse(params[key]);
    if (field.success) Object.assign(filters, { [key]: field.data });
    else if (Object.hasOwn(searchFieldMessages, key)) {
      const visibleKey = key as keyof SearchFieldErrors;
      errors[visibleKey] = searchFieldMessages[visibleKey];
    }
  }
  if (filters.from && filters.to && filters.from > filters.to)
    errors.to = "끝 날짜를 시작 날짜와 같거나 더 늦게 입력해 주세요.";
  if (filters.kind !== "reading" && (filters.dateBasis !== "read" || filters.review))
    errors.kind = "날짜 기준과 확인 상태를 적용하려면 독서 기록을 골라 주세요.";
  return { valid: false, filters, errors };
}

export const recordKinds = ["reading", "writing", "draft"] as const;
export type RecordKind = (typeof recordKinds)[number];
export const recordLookupSchema = z.object({ id: z.uuid(), classroom: z.uuid(), kind: z.enum(recordKinds) });
export type RecordLookup = z.infer<typeof recordLookupSchema>;
export type LearningRecord = {
  kind: RecordKind;
  id: string;
  classroom_id: string;
  student_name: string;
  title: string;
  recorded_on: string;
  created_at?: string;
  verified?: boolean;
  status: string;
  version: number;
  assignment_id: string | null;
  activity: string;
};
export type SearchResult = {
  total: number;
  page: number;
  pageSize: number;
  rows: LearningRecord[];
};
export type ClassInsight = {
  id: string;
  name: string;
  students: number;
  ready: number;
  missing: number;
  overdue: number;
  submitted: number;
  revision: number;
  completed: number;
  reading: number;
  unread: number;
  attention: number;
};
export type ClassOverview = {
  asOf: string;
  page: number;
  pageSize: number;
  studentTotal: number;
  classes: ClassInsight[];
  unread: number;
  alertTotal: number;
  students: {
    classroom_id: string;
    student_id: string;
    display_name: string;
    consent_status: string;
    account_active: boolean;
    must_change_password: boolean;
    missing: number;
    overdue: number;
    revision: number;
    last_activity: string | null;
  }[];
  alerts: {
    kind: string;
    id: string;
    classroom_id: string;
    student_id: string;
    student_name: string;
    at: string;
    assignment_id: string | null;
    unread: boolean;
  }[];
};
export const recordLabels: Record<string, string> = {
  reading: "독서 기록",
  writing: "제출한 글",
  draft: "작성 중인 초안",
};
export const recordStatus: Record<string, string> = {
  reading: "읽는 중",
  completed: "완료",
  submitted: "교사 확인 대기",
  revision_requested: "고쳐쓰기",
  draft: "작성 중",
};
export function readingRecordStatus(status: string, verified: boolean) {
  if (verified) return "교사 확인 완료";
  return status === "completed" ? "완독 · 확인 대기" : "읽는 중";
}
export function searchHref(
  filters: Partial<SearchFilters>,
  changes: Partial<SearchFilters> = {},
) {
  const params = new URLSearchParams({ tab: "search" });
  for (const [k, v] of Object.entries({ ...filters, ...changes }))
    if (v !== undefined && v !== null && (v !== "" || k === "classroom") && !(k === "dateBasis" && v === "read"))
      params.set(k, String(v));
  return "/hub?" + params;
}

export function recordDetailHref(record: { id: string; classroom_id: string; kind: RecordKind }, from: string) {
  const params = new URLSearchParams({ classroom: record.classroom_id, kind: record.kind, from });
  return "/records/" + record.id + "?" + params;
}

export const searchRecordElementId = (kind: RecordKind, id: string) => `search-record-${kind}-${id}`;

export function recordReturnHref(from: unknown, classroom: string, opened?: { kind: RecordKind; id: string }) {
  const fallback = searchHref({ classroom });
  if (typeof from !== "string" || !from.startsWith("/hub?") || from.length > 1200) return fallback;
  const query = new URLSearchParams(from.slice(5));
  if (query.get("tab") === "search") {
    const parsed = parseSearchForm(Object.fromEntries(query));
    if (parsed.valid) {
      const href = searchHref(parsed.filters);
      return opened ? href + "&" + new URLSearchParams({ focusRecord: searchRecordElementId(opened.kind, opened.id) }) : href;
    }
  }
  if (query.get("tab") === "today") {
    const selected = query.get("classroom");
    const page = Number(query.get("todayPage") ?? 1);
    if ((selected === "" || selected === classroom) && Number.isInteger(page) && page >= 1 && page <= 100000)
      return hubHref("today", selected, { todayPage: page });
  }
  return fallback;
}
