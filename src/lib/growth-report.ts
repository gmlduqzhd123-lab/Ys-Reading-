import type { ExportBundle } from "./export-documents";
import type { ReportEvidence } from "./workshop-operations";
import { pageDestination } from "./login-entry";
import { z } from "zod";

type ReportPeriod = { from: string | null; until: string | null };
export const reportReviewLabels = {
  draft: "초안",
  reviewed: "검토 완료",
  published: "학생 공개",
  withdrawn: "공개 취소",
};
type ReportReviewState = keyof typeof reportReviewLabels;
export type ReportArchiveFilters = ReportPeriod & {
  state: ReportReviewState | "all";
  page: number;
};
export type ReportNavigation = {
  studentQuery?: string;
  studentPage?: number;
  archive?: ReportArchiveFilters;
};
export type ReportContext = ReportPeriod & {
  classroom: string;
  student: string;
  worksPage?: number;
  evidencePage?: number;
} & ReportNavigation;

const reportDate = z.iso.date();
const reportReviewState = z.enum(["draft", "reviewed", "published", "withdrawn"]);
export function reportPage(raw: string | undefined, max = 100000) {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? Math.min(value, max) : 1;
}

export function reportStudentSearch(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 80) : "";
}

export function reportArchiveFilters(params: Record<string, string | undefined>): ReportArchiveFilters | null {
  const from = params.archiveFrom || null;
  const until = params.archiveUntil || null;
  if (
    (from !== null && !reportDate.safeParse(from).success) ||
    (until !== null && !reportDate.safeParse(until).success) ||
    (from && until && from > until)
  ) return null;
  const state = reportReviewState.safeParse(params.archiveState);
  return { from, until, state: state.data ?? "all", page: reportPage(params.page) };
}

export function reportArchiveParams(archive: ReportArchiveFilters | null | undefined) {
  return {
    archiveFrom: archive?.from ?? undefined,
    archiveUntil: archive?.until ?? undefined,
    archiveState: archive && archive.state !== "all" ? archive.state : undefined,
    page: archive && archive.page > 1 ? String(archive.page) : undefined,
  };
}

export function reportPeriod(first: unknown, last: unknown): ReportPeriod | null {
  if ((first == null || first === "") && (last == null || last === ""))
    return { from: null, until: null };
  const from = reportDate.safeParse(first);
  const until = reportDate.safeParse(last);
  if (
    !from.success ||
    !until.success ||
    from.data > until.data ||
    Date.parse(until.data) - Date.parse(from.data) > 1096 * 86400000
  ) return null;
  return { from: from.data, until: until.data };
}

export function reportEvidenceContext(
  params: Record<string, string | undefined>,
  classroom: string,
): ReportContext | null {
  if (
    params.section !== "evidence" ||
    params.report !== "1" ||
    params.classroom !== classroom
  ) return null;
  const student = z.uuid().safeParse(params.student);
  const period = reportPeriod(params.from, params.until);
  if (!student.success || !period) return null;
  const archive = reportArchiveFilters({ ...params, page: params.reportArchivePage });
  return {
    classroom,
    student: student.data,
    ...period,
    worksPage: params.worksPage ? reportPage(params.worksPage) : undefined,
    evidencePage: params.evidencePage ? reportPage(params.evidencePage, 10000) : undefined,
    studentQuery: reportStudentSearch(params.reportStudentQuery) || undefined,
    studentPage: params.studentPage ? reportPage(params.studentPage) : undefined,
    archive: archive && (archive.from || archive.until || archive.state !== "all" || archive.page > 1)
      ? archive : undefined,
  };
}

function reportQuery({ classroom, student, from, until, worksPage, evidencePage, studentQuery, studentPage, archive }: ReportContext) {
  return {
    classroom,
    student,
    from: from ?? undefined,
    until: until ?? undefined,
    worksPage: worksPage && worksPage > 1 ? String(worksPage) : undefined,
    evidencePage: evidencePage && evidencePage > 1 ? String(evidencePage) : undefined,
    q: studentQuery || undefined,
    studentPage: studentPage && studentPage > 1 ? String(studentPage) : undefined,
    ...reportArchiveParams(archive),
  };
}

export function reportEvidenceHref(context: ReportContext) {
  const { q, page, ...scope } = reportQuery(context);
  return pageDestination("/classroom", {
    ...scope,
    section: "evidence",
    report: "1",
    reportStudentQuery: q,
    reportArchivePage: page,
  }) + "#evidence";
}

export function reportComposerHref(context: ReportContext) {
  return pageDestination("/reports", reportQuery(context)) + "#report-composer";
}

export type ReportStudentReadiness = "ready" | "inactive" | "consent" | "password" | "unavailable";
export const reportStudentReadinessLabels: Record<ReportStudentReadiness, string> = {
  ready: "참여 준비 완료",
  inactive: "이용·연결 중지",
  consent: "동의 확인 대기",
  password: "비밀번호 변경 대기",
  unavailable: "선택 가능 여부 확인 필요",
};
export type SelectedReportWork = { id: string; title: string; version: number };

export function reportWorkIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => z.uuid().safeParse(id).success))].slice(0, 3);
}
export interface ReportSnapshot {
  sources?: ReportEvidence[];
  asOf: string;
  student: { id: string; name: string };
  classroom: {
    id: string;
    name: string;
    year: number | null;
    semester: number | null;
  };
  from: string | null;
  until: string | null;
  counts: {
    readingLogs: number;
    completedBooks: number;
    completedMissions: number;
    resubmissions: number;
    feedback: number;
    xp: number;
    attendanceDays: number;
  };
  badges: { code: string; period_key: string; evidence_count: number }[];
  works: {
    id: string;
    title: string;
    body: string;
    version: number;
    created_at: string;
    firstTitle?: string;
    firstBody?: string;
    firstDate?: string;
  }[];
}
export interface GrowthReport {
  id: string;
  title: string;
  teacher_note: string;
  version: number;
  published_at: string | null;
  created_at: string;
  snapshot: ReportSnapshot;
  review_state?: "draft" | "reviewed" | "published" | "withdrawn";
  review_revision?: number;
}
export interface ReportState extends ReportSnapshot {
  evidenceCandidates?: ReportEvidence[];
  evidenceTotal?: number;
  evidencePage?: number;
  sourceToken: string;
  page: number;
  candidateTotal: number;
  latestVersion: number;
}
export const reportCounts: Record<keyof ReportSnapshot["counts"], string> = {
  readingLogs: "남긴 독서 기록",
  completedBooks: "완독 표시한 책",
  completedMissions: "완료한 글쓰기 미션",
  resubmissions: "다시 제출한 횟수",
  feedback: "받은 피드백",
  xp: "학급 활동 경험치",
  attendanceDays: "책숲 출석 활동일",
};
export function reportBundle(report: GrowthReport): ExportBundle {
  const s = report.snapshot;
  return {
    title: report.title,
    entries: [
      {
        title: s.student.name + "의 활동 기록",
        meta: `${s.classroom.name} · ${s.classroom.year ?? "학년도 미설정"}${s.classroom.semester ? "학년도 " + s.classroom.semester + "학기" : ""} · 보고서 ${report.version}판`,
        body: [
          s.from ? `${s.from} ~ ${s.until}` : "이 학급의 전체 기간",
          ...Object.entries(reportCounts).map(
            ([key, label]) =>
              `${label}: ${s.counts[key as keyof typeof s.counts]}`,
          ),
          "책 수는 ISBN 또는 제목·저자 기준입니다. 출석은 책숲 활동 기준이며 학교 출결과 다릅니다. 다시 제출한 횟수는 수정 실력이나 성적을 평가한 값이 아닙니다.",
        ].join("\n"),
      },
      {
        title: "선생님의 관찰과 응원",
        meta: "선생님이 원본을 확인하고 작성한 의견",
        body: report.teacher_note || "별도 의견 없음",
      },
      ...s.works.flatMap((w) => {
        const final = {
          title: w.title,
          meta: `선생님이 선택한 대표 작품 · ${w.version}번째 글`,
          body: w.body,
        };
        return w.version > 1 && w.firstBody !== undefined
          ? [
              {
                title: w.firstTitle || "처음 제출한 글",
                meta: "같은 미션에서 처음 제출한 글 · 수정 과정 비교 자료",
                body: w.firstBody,
              },
              final,
            ]
          : [final];
      }),
      ...(s.sources ?? []).map((v) => ({
        title: v.title,
        body: v.body,
        meta:
          v.kind === "paper"
            ? "선생님이 선택한 종이 활동 관찰"
            : "선생님이 선택한 활동지·퀴즈 · " + v.version + "번째 제출",
      })),
    ],
  };
}
