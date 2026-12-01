import Link from "next/link";
import { z } from "zod";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadOperationsWorkspace } from "@/lib/operations-workspace";
import {
  ReportComposer,
  ReportArchive,
  ReportBatch,
  ReportReadNotice,
} from "@/components/growth-reports";
import {
  reportArchiveFilters,
  reportArchiveParams,
  reportPage,
  reportReviewLabels,
  reportStudentReadinessLabels,
  reportStudentSearch,
  reportPeriod,
  type GrowthReport,
  type ReportState,
  type ReportStudentReadiness,
} from "@/lib/growth-report";
import type { CollaborationState } from "@/lib/collaboration";
import { pageDestination } from "@/lib/login-entry";
import { withClassroom } from "@/lib/hub-navigation";
export const metadata = { title: "학기 성장 보고서" };
const reportsPerPage = 10;

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams,
    p = await requireProfile({ next: pageDestination("/reports", params) }),
    c = await createClient(),
    teacher = p.role === "teacher";
  const staff = teacher
    ? await c.rpc("collaboration_state", { p_classroom: null, p_page: 1 })
    : null;
  const ownedClasses = staff?.data
    ? (staff.data as CollaborationState).classes.filter((x) => x.read)
    : [];
  const ownedSelected =
    ownedClasses.find((x) => x.id === params.classroom)?.id ??
    ownedClasses[0]?.id;
  const staffClass = ownedClasses.find((x) => x.id === ownedSelected);
  const studentPage = reportPage(params.studentPage);
  const studentQuery = reportStudentSearch(params.q);
  const delegated =
    staffClass && !staffClass.owner
      ? await c.rpc("report_staff_name_search", {
          p_classroom: ownedSelected,
          p_query: studentQuery,
          p_page: studentPage,
        })
      : null;
  const delegatedData = delegated?.data as {
    students: { id: string; display_name: string; login_id?: undefined }[];
    total: number;
  } | null;
  const studentsPerPage = delegatedData ? 30 : 50;
  const workspace = delegatedData
      ? {
          selected: ownedSelected,
          students: delegatedData.students,
          totals: { students: delegatedData.total },
          pages: { q: studentQuery, studentPage },
        }
      : staffClass?.owner && ownedSelected
        ? await loadOperationsWorkspace(ownedSelected, { ...params, q: studentQuery }).catch(() => null)
        : null,
    cls = ownedSelected ?? null,
    student = z.uuid().safeParse(params.student).success
      ? params.student
      : null,
    worksPage = reportPage(params.worksPage),
    evidencePage = reportPage(params.evidencePage, 10000);
  const from = params.from || null,
    until = params.until || null,
    datesValid = reportPeriod(from, until) !== null;
  const archive = reportArchiveFilters(teacher ? params : { page: params.page });
  const page = archive?.page ?? 1;
  const archiveInputs = Object.entries({ ...reportArchiveParams(archive), page: undefined })
    .filter((entry): entry is [string, string] => !!entry[1])
    .map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />);
  let query = c
    .from("term_reports")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .order("id")
    .range((page - 1) * reportsPerPage, page * reportsPerPage - 1);
  if (teacher) {
    if (cls) query = query.eq("classroom_id", cls);
    if (student) query = query.eq("student_id", student);
  } else query = query.eq("student_id", p.id);
  if (archive?.from) query = query.gte("snapshot->>from", archive.from);
  if (archive?.until) query = query.lte("snapshot->>until", archive.until);
  if (archive && archive.state !== "all") query = query.eq("review_state", archive.state);
  const reportQuery = cls && staffClass?.review
    ? c.rpc("report_student_readiness", {
        p_classroom: cls,
        p_students: [...new Set([...(workspace?.students.map((s) => s.id) ?? []), ...(student ? [student] : [])])],
      })
    : null;
  const [reports, readiness] = await Promise.all([
    archive && (!teacher || cls) ? query : null,
    reportQuery,
  ]);
  const readinessByStudent = (readiness?.data ?? {}) as Record<string, ReportStudentReadiness>;
  const selectedReadiness = student ? readinessByStudent[student] ?? "unavailable" : null;

  let state: ReportState | null = null;
  let workFailed = false;
  let evidenceFailed = false;
  if (staffClass?.review && cls && student && selectedReadiness === "ready" && datesValid) {
    const scope = { p_classroom: cls, p_student: student, p_from: from, p_until: until };
    const [work, evidence] = await Promise.all([
      c.rpc("growth_report_state", { ...scope, p_page: worksPage }),
      c.rpc("classroom_report_candidates", { ...scope, p_page: evidencePage }),
    ]);
    workFailed = Boolean(work.error || !work.data);
    evidenceFailed = Boolean(evidence.error || !evidence.data);
    if (!workFailed) state = {
      ...(work.data as ReportState),
      evidenceCandidates: evidence.data?.items,
      evidenceTotal: evidence.data?.total,
      evidencePage,
    };
  }

  function href(changes: Record<string, string | undefined>) {
    return pageDestination("/reports", { ...params, ...changes });
  }
  return (
    <div className="operations-page">
      <span className="eyebrow">GROWTH RECORD</span>
      <h1>학기 성장 보고서</h1>
      <p>
        활동 기록과 대표 작품을 모으고 선생님이 직접 확인한 관찰 의견을
        남깁니다. 학생 간 순위나 성적을 자동으로 매기지 않습니다.
      </p>
      {(staff?.error || (staffClass && !workspace)) && (
        <ReportReadNotice message="학급 학생 명단을 읽지 못했어요." label="학생 명단 다시 불러오기" />
      )}
      {teacher && workspace && (
        <section className="panel">
          <h2>학급·학생·기간 선택</h2>
          <form method="get">
            {archiveInputs}
            <label className="field">
              담당 학급
              <select name="classroom" defaultValue={cls ?? ""}>
                {ownedClasses.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {staffClass?.owner ? "학생 이름·아이디 찾기" : "학생 이름 찾기"}
              <input name="q" defaultValue={studentQuery} maxLength={80} />
            </label>
            <button className="button button-outline">학급·명단 확인</button>
          </form>
          <p>
            현재 명단 {workspace.students.length}명 / 검색 결과{" "}
            {workspace.totals?.students ?? 0}명
          </p>
          <form method="get">
            {archiveInputs}
            <input type="hidden" name="classroom" value={cls ?? ""} />
            <input type="hidden" name="q" value={workspace.pages?.q ?? ""} />
            <input
              type="hidden"
              name="studentPage"
              value={workspace.pages?.studentPage ?? 1}
            />
            <label className="field">
              {staffClass?.review ? "보고서 학생" : "저장한 보고서의 학생"}
              <select name="student" aria-label={staffClass?.review ? "보고서 학생" : "저장한 보고서의 학생"}
                defaultValue={student ?? ""} required>
                <option value="">학생을 선택해 주세요</option>
                {student &&
                  !workspace.students.some((s) => s.id === student) &&
                  state && (
                    <option value={student}>{state.student.name}</option>
                  )}
                {workspace.students.map((s) => {
                  const readiness = readinessByStudent[s.id] ?? "unavailable";
                  return <option key={s.id} value={s.id} disabled={staffClass?.review === true && readiness !== "ready"}>
                    {s.display_name}
                    {staffClass?.owner && " · " + (s.login_id ?? "개인 계정")}
                    {staffClass?.review && readiness !== "ready" && " · " + reportStudentReadinessLabels[readiness]}
                  </option>;
                })}
              </select>
            </label>
            {staffClass?.review && <div className="hub-row">
              <label className="field">
                시작일 · 비우면 전체 기간
                <input type="date" name="from" defaultValue={from ?? ""} />
              </label>
              <label className="field">
                종료일
                <input type="date" name="until" defaultValue={until ?? ""} />
              </label>
            </div>}
            <button className="button button-primary">
              {staffClass?.review ? "성장 기록 불러오기" : "학생별 저장 보고서 보기"}
            </button>
          </form>
          <nav className="hub-inline" aria-label="학생 명단 페이지">
            {(workspace.pages?.studentPage ?? 1) > 1 && (
              <Link
                href={href({
                  studentPage: String((workspace.pages?.studentPage ?? 1) - 1),
                })}
              >
                이전 학생
              </Link>
            )}
            {(workspace.pages?.studentPage ?? 1) * studentsPerPage <
              (workspace.totals?.students ?? 0) && (
              <Link
                href={href({
                  studentPage: String((workspace.pages?.studentPage ?? 1) + 1),
                })}
              >
                다음 학생
              </Link>
            )}
          </nav>
        </section>
      )}
      {!datesValid && (
        <p role="alert" className="notice">
          시작일·종료일을 함께 입력하고, 3년 이내의 올바른 순서로 선택해 주세요.
        </p>
      )}
      {readiness?.error ? (
        <ReportReadNotice message="학생의 참여 준비 상태를 확인하지 못했어요." label="참여 준비 상태 다시 확인" />
      ) : staffClass?.review && selectedReadiness && selectedReadiness !== "ready" && (
        <p role="status" className="notice">
          이 학생의 보고서 작성 상태는 ‘{reportStudentReadinessLabels[selectedReadiness]}’예요.{" "}
          {staffClass.owner && <Link href={withClassroom("/operations#participation-readiness", cls ?? undefined)}>
            학급 참여 준비 확인
          </Link>}
        </p>
      )}
      {teacher && staffClass?.review && cls && datesValid && (
        <ReportBatch
          key={JSON.stringify([cls, from, until])}
          classroom={cls}
          from={from}
          until={until}
        />
      )}
      {workFailed && <ReportReadNotice message="성장 기록을 준비하지 못했어요." label="성장 기록 다시 불러오기" />}
      {state && staffClass?.review && (
        <ReportComposer
          owner={p.id}
          key={JSON.stringify([cls, student, from, until])}
          state={state}
          evidenceFailed={evidenceFailed}
          navigation={{ studentQuery, studentPage, archive: archive ?? undefined }}
          previousWorks={worksPage > 1 ? href({ worksPage: String(worksPage - 1) }) : undefined}
          nextWorks={worksPage * 20 < state.candidateTotal ? href({ worksPage: String(worksPage + 1) }) : undefined}
          previousEvidence={evidencePage > 1 ? href({ evidencePage: String(evidencePage - 1) }) : undefined}
          nextEvidence={evidencePage * 30 < (state.evidenceTotal ?? 0) ? href({ evidencePage: String(evidencePage + 1) }) : undefined}
        />
      )}
      <div id="report-archive">
        {teacher && cls && (
          <section className="panel">
            <h2>저장한 보고서 찾기</h2>
            <form method="get" action="/reports#report-archive">
              {Object.entries({
                classroom: cls, student, q: studentQuery,
                from, until, studentPage, worksPage, evidencePage,
              }).map(([name, value]) => value != null && value !== "" &&
                <input key={name} type="hidden" name={name} value={value} />)}
              <p className="form-help">
                저장일과 별개로, 보고서에 기록된 활동 기간이 입력한 날짜 범위 안에 있는 판을 찾아요.
                학급 전체 기간으로 저장한 판도 보려면 날짜를 비워 주세요.
              </p>
              <div className="hub-row">
                <label className="field">
                  보관함 활동 시작일
                  <input name="archiveFrom" type="date" defaultValue={params.archiveFrom ?? ""} />
                </label>
                <label className="field">
                  보관함 활동 종료일
                  <input name="archiveUntil" type="date" defaultValue={params.archiveUntil ?? ""} />
                </label>
                <label className="field">
                  보관함 공개 상태
                  <select name="archiveState" aria-label="보관함 공개 상태" defaultValue={archive?.state ?? "all"}>
                    <option value="all">모든 상태</option>
                    {Object.entries(reportReviewLabels).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="button-row">
                <button className="button button-primary">보관함 검색</button>
                <Link className="button button-outline" href={href({
                  archiveFrom: undefined, archiveUntil: undefined, archiveState: undefined, page: undefined,
                }) + "#report-archive"}>보관함 조건 지우기</Link>
              </div>
            </form>
            {!archive && <p role="alert" className="notice">
              보관함의 시작일과 종료일을 올바른 순서로 입력해 주세요.
            </p>}
          </section>
        )}
        {reports?.error ? (
          <ReportReadNotice message="저장한 보고서를 읽지 못했어요." label="저장한 보고서 다시 불러오기" />
        ) : reports && archive && (
          <>
            <ReportArchive
              reports={(reports.data ?? []) as GrowthReport[]}
              teacher={teacher && staffClass?.review === true}
              filtered={!!(archive.from || archive.until || archive.state !== "all")}
            />
            <nav className="hub-inline" aria-label="저장한 보고서 페이지">
              <span>
                {reports.count ?? 0}건 · {page}페이지
              </span>
              {page > 1 && (
                <Link href={href({ page: String(page - 1) }) + "#report-archive"}>이전 보고서</Link>
              )}
              {page * reportsPerPage < (reports.count ?? 0) && (
                <Link href={href({ page: String(page + 1) }) + "#report-archive"}>다음 보고서</Link>
              )}
            </nav>
          </>
        )}
      </div>
      <Link href="/hub?tab=terms" className="text-link">
        학기 종료·진급 관리 →
      </Link>
    </div>
  );
}
