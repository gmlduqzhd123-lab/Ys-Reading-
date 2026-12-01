import { it, expect } from "vitest";
import {
  reportBundle,
  reportArchiveFilters,
  reportComposerHref,
  reportEvidenceContext,
  reportEvidenceHref,
  reportPeriod,
  type GrowthReport,
} from "@/lib/growth-report";

it("returns to the same student, period and pages after opening classroom records", () => {
  const classroom = "10000000-0000-4000-8000-000000000001";
  const context = {
    classroom,
    student: "10000000-0000-4000-8000-000000000002",
    from: "2026-03-01",
    until: "2026-04-30",
    worksPage: 2,
    evidencePage: 3,
    studentQuery: "합성 학생",
    studentPage: 2,
    archive: { from: "2026-01-01", until: "2026-01-31", state: "reviewed" as const, page: 3 },
  };
  const source = new URL(reportEvidenceHref(context), "https://report.example");
  expect([source.pathname, source.hash]).toEqual(["/classroom", "#evidence"]);
  const params = Object.fromEntries(source.searchParams);
  const returning = reportEvidenceContext({ ...params, next: "/outside" }, classroom);
  expect(returning).toEqual(context);
  const composer = new URL(reportComposerHref(returning!), source.origin);
  expect([composer.pathname, composer.hash]).toEqual(["/reports", "#report-composer"]);
  expect(Object.fromEntries(composer.searchParams)).toEqual({
    classroom, student: context.student, from: context.from, until: context.until,
    worksPage: "2", evidencePage: "3", q: "합성 학생", studentPage: "2",
    archiveFrom: "2026-01-01", archiveUntil: "2026-01-31", archiveState: "reviewed", page: "3",
  });
  expect(reportEvidenceContext(params, context.student)).toBeNull();
  expect(reportEvidenceContext({ ...params, section: "today" }, classroom)).toBeNull();
  expect(reportEvidenceContext({ ...params, report: undefined }, classroom)).toBeNull();
  expect(reportEvidenceContext({ ...params, student: "invalid" }, classroom)).toBeNull();
});

it("validates the archive independently of authoring dates and resets malformed page or state", () => {
  expect(reportArchiveFilters({
    from: "2026-05-01", until: "2026-05-31",
    archiveFrom: "2026-01-01", archiveState: "withdrawn", page: "2",
  })).toEqual({ from: "2026-01-01", until: null, state: "withdrawn", page: 2 });
  expect(reportArchiveFilters({ archiveState: "bad", page: "2.5" }))
    .toEqual({ from: null, until: null, state: "all", page: 1 });
  expect(reportArchiveFilters({ archiveFrom: "2026-02-29" })).toBeNull();
  expect(reportArchiveFilters({ archiveFrom: "2026-04-01", archiveUntil: "2026-03-01" })).toBeNull();
});

it("accepts the whole report period and rejects invalid date ranges", () => {
  expect(reportPeriod(undefined, "")).toEqual({ from: null, until: null });
  expect(reportPeriod("2026-03-01", "2026-03-01")).toEqual({
    from: "2026-03-01", until: "2026-03-01",
  });
  expect(reportPeriod("2026-03-01", undefined)).toBeNull();
  expect(reportPeriod("2026-02-29", "2026-03-01")).toBeNull();
  expect(reportPeriod("2026-03-01", "2026-02-28")).toBeNull();
  expect(reportPeriod("2020-01-01", "2026-01-01")).toBeNull();
});
it("preserves factual counts, teacher text and first/final work without inventing assessment", () => {
  const r: GrowthReport = {
    id: "report",
    title: "나의 기록",
    teacher_note: "=교사 관찰\n성장 응원",
    version: 2,
    published_at: null,
    created_at: "2026-11-02",
    snapshot: {
      asOf: "2026-11-02",
      student: { id: "s", name: "학생" },
      classroom: { id: "c", name: "학급", year: 2026, semester: 2 },
      from: null,
      until: null,
      counts: {
        readingLogs: 3,
        completedBooks: 1,
        completedMissions: 2,
        resubmissions: 1,
        feedback: 2,
        xp: 90,
        attendanceDays: 4,
      },
      badges: [],
      works: [
        {
          id: "w",
          title: "수정 <글>",
          body: "최종\n원문",
          version: 2,
          created_at: "2026-11-02",
          firstTitle: "초고",
          firstBody: "처음 원문",
        },
      ],
    },
  };
  r.snapshot.sources = [
    {
      key: "paper:source",
      kind: "paper",
      title: "종이 활동 관찰",
      body: "직접 확인한 교사의 관찰",
      version: 1,
      created_at: "2026-11-02",
    },
  ];
  const b = reportBundle(r);
  expect(b.entries[0].body).toContain("완독 표시한 책: 1");
  expect(b.entries[0].body).toContain("학교 출결과 다릅니다");
  expect(b.entries[1].body).toBe(r.teacher_note);
  expect(b.entries.slice(2).map((x) => x.body)).toEqual([
    "처음 원문",
    "최종\n원문",
    "직접 확인한 교사의 관찰",
  ]);
  expect(JSON.stringify(b)).not.toContain("우수 등급");
});
