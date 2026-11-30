import { loadHub } from "@/lib/hub-data";
import { Suspense } from "react";
import { TeacherWeeklySummary } from "@/components/participation/weekly-summary";
import { redirect } from "next/navigation";
import { activeClassroom } from "@/lib/classroom-context-server";
import { createClient } from "@/lib/supabase/server";
import {
  PlazaReports,
  type PlazaReportState,
} from "@/components/participation/plaza-reports";
import { LearningHub } from "@/components/hub/learning-hub";
import { googleConnectionState } from "@/lib/google-drive";
import { loadParticipation } from "@/lib/participation-data";
import {
  loadStudentToday,
  loadReviewQueue,
} from "@/lib/learning-queues-server";
import { requireProfile } from "@/lib/auth";
import { pageDestination } from "@/lib/login-entry";
import { hubTabPermission } from "@/lib/hub-navigation";
import { z } from "zod";
import type { ClassroomToolState } from "@/lib/classroom-tools";
import { parseSearchForm } from "@/lib/classroom-insights";
import { loadOverview, loadRecordSearch } from "@/lib/insights-server";
import {
  loadGrowth,
  loadTerms,
  loadHandovers,
} from "@/lib/growth-terms-server";
export const metadata = { title: "나의 책장 · 함께 자라는 책숲" };
export default async function HubPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const profile = await requireProfile({ next: pageDestination("/hub", params) });
  params.classroom = await activeClassroom(profile.id, params.classroom);
  const allowed = [
    "today",
    "reading",
    "exports",
    "growth",
    "plaza",
    "exhibitions",
    "economy",
    "manage",
    "search",
    "terms",
    ...(profile.role === "teacher" ? ["review", "packs", "overview"] : []),
  ];
  const tab = params.tab && allowed.includes(params.tab) ? params.tab : "today";
  const { valid: validFilters, filters, errors: searchFieldErrors } = parseSearchForm(params);
  const linkedRecord = tab === "reading" && profile.role === "student"
    ? z.uuid().safeParse(params.record).data
    : undefined;
  // Capture the visible version before loading page data. The first browser
  // probe can then detect updates that arrive during rendering/hydration.
  let learningToken = "";
  if (profile.role === "teacher" || profile.consent_status === "verified")
    try {
      const client = await createClient(),
        r = await client
          .rpc("learning_change_token", {
            p_classroom: filters.classroom || null,
          })
          .abortSignal(AbortSignal.timeout(5000));
      if (typeof r.data === "string") learningToken = r.data;
    } catch {}
  const data = await loadHub(
    linkedRecord || ["search", "overview"].includes(tab) ? 1 : Number(params.page ?? 1),
    tab,
    filters.classroom,
    linkedRecord,
    params.exportKind,
  );
  if (profile.role === "teacher") {
    const permission = hubTabPermission(tab);
    if (permission && !data.staffClasses?.some(c => (!filters.classroom || c.id === filters.classroom) && c[permission]))
      redirect(filters.classroom ? "/collaboration?classroom=" + filters.classroom : "/collaboration");
  }
  const [
    google,
    participation,
    studentToday,
    overview,
    search,
    growth,
    terms,
    reviewQueue,
    handovers,
  ] = await Promise.all([
    googleConnectionState(),
    ["growth", "economy", "exhibitions", "packs"].includes(tab)
      ? loadParticipation()
      : Promise.resolve(null),
    tab === "today" && profile.role === "student"
      ? loadStudentToday(Number(params.todayPage ?? 1), data.selectedClassroom ? data.classes[0] : undefined)
      : Promise.resolve(null),
    profile.role === "teacher" && ["today", "overview"].includes(tab)
      ? loadOverview(filters.classroom, filters.page)
      : Promise.resolve(null),
    tab === "search" &&
    validFilters &&
    (profile.consent_status === "verified" || profile.role === "teacher")
      ? loadRecordSearch(filters)
      : Promise.resolve(null),
    tab === "growth" || (tab === "reading" && profile.role === "student")
      ? loadGrowth()
      : Promise.resolve(null),
    tab === "terms"
      ? loadTerms(params.classroom, Number(params.rosterPage ?? 1))
      : Promise.resolve(null),
    tab === "review" && profile.role === "teacher"
      ? loadReviewQueue(
          params.classroom,
          params.reviewKind,
          Number(params.reviewPage ?? 1),
          params,
        )
      : Promise.resolve(null),
    tab === "terms" && profile.role === "teacher"
      ? loadHandovers()
      : Promise.resolve(null),
  ]);
  let plazaReports: PlazaReportState | null = null;
  if (
    tab === "plaza" &&
    (profile.role === "teacher" || profile.consent_status === "verified")
  ) {
    const c = await createClient(),
      r = await c.rpc("plaza_report_state", {
        p_page: Math.max(1, Math.min(100000, Number(params.reportPage) || 1)),
      });
    if (r.error) throw Error("광장 확인 요청을 읽지 못했어요.");
    plazaReports = r.data;
  }
  let classroomTools: ClassroomToolState | null = null;
  let quickReadingUnavailable = false;
  const activeReadingClasses = data.classes.filter(classroom => classroom.term_state !== "archived");
  const toolsClass = activeReadingClasses.length === 1 ? activeReadingClasses[0].id : undefined;
  if (
    profile.role === "student" &&
    profile.consent_status === "verified" &&
    data.schemaReady &&
    toolsClass &&
    (tab === "today" || (tab === "reading" && !linkedRecord))
  ) {
    try {
      const c = await createClient();
      const r = await c.rpc("classroom_tool_state", {
        p_classroom: toolsClass,
        p_query: "",
        p_page: 1,
      }).abortSignal(AbortSignal.timeout(8000));
      if (r.error || !r.data) throw Error("간편 독서 기록을 읽지 못했어요. 연결을 확인해 주세요.");
      classroomTools = r.data as ClassroomToolState;
    } catch (error) {
      if (tab !== "today") throw error;
      quickReadingUnavailable = true;
    }
  }
  return (
    <>
      <LearningHub
        data={data}
        classroomTools={classroomTools}
        quickReadingUnavailable={quickReadingUnavailable}
        learningToken={learningToken}
        initialTab={tab}
        google={google}
        googleNotice={params.google}
        linkedRecord={linkedRecord}
        editLinkedRecord={params.edit === "1"}
        participation={participation}
        studentToday={studentToday}
        reviewQueue={reviewQueue}
        handovers={handovers}
        overview={overview}
        search={search?.data}
        searchIssue={search?.issue}
        filters={filters}
        growth={growth}
        terms={terms}
        searchFieldErrors={searchFieldErrors}
        searchError={
          !validFilters
            ? "검색 조건을 확인해 주세요. 입력 내용을 확인한 뒤 다시 검색할 수 있어요."
            : undefined
        }
      />
      {plazaReports && <PlazaReports state={plazaReports} />}
      {profile.role === "teacher" && tab === "overview" && (
        <Suspense fallback={<p role="status">주간 학습 요약을 읽고 있어요…</p>}>
          <TeacherWeeklySummary
            classroom={filters.classroom}
            week={params.week}
          />
        </Suspense>
      )}
    </>
  );
}
