"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  recordLabels,
  recordStatus,
  searchHref,
  type LearningRecord,
  type RecordKind,
  type SearchFieldErrors,
  type SearchFilters,
  type SearchResult,
} from "@/lib/classroom-insights";
import type { Classroom } from "@/lib/data";
import { exportSelectionLimit } from "@/lib/export-selection";

function RecordBody({ record, owner }: { record: LearningRecord; owner: string }) {
  const request = useRef<AbortController | null>(null);
  const [details, setDetails] = useState<{ body: string; question: string } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState("loading");
    setDetails(null);
    try {
      const query = new URLSearchParams({ id: record.id, classroom: record.classroom_id, kind: record.kind });
      const response = await fetch("/api/record-detail?" + query, {
        cache: "no-store",
        headers: { "x-bookforest-actor": owner },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      });
      if (!response.ok) throw Error("RECORD_UNAVAILABLE");
      const result = await response.json();
      if (!controller.signal.aborted) {
        setDetails(result);
        setState("idle");
      }
    } catch {
      if (!controller.signal.aborted) setState("error");
    }
  }

  return <details onToggle={event => {
    if (event.currentTarget.open) void load();
    else {
      request.current?.abort();
      setDetails(null);
      setState("idle");
    }
  }}>
    <summary>기록 펼쳐 읽기</summary>
    {state === "loading" && <p role="status">기록을 읽고 있어요…</p>}
    {state === "error" && <div className="notice">
      <p role="status">기록을 읽지 못했어요. 연결과 접근 권한을 확인해 주세요.</p>
      <button type="button" className="button button-outline" onClick={() => void load()}>본문 다시 읽기</button>
    </div>}
    {details && <>
      <p className="submission-body">{details.body || "아직 내용이 없어요."}</p>
      {details.question && <p className="submission-body">질문 · {details.question}</p>}
    </>}
  </details>;
}

export function RecordSearch({
  data,
  filters,
  classes,
  teacher,
  owner,
  error,
  fieldErrors = {},
}: {
  data: SearchResult | null;
  filters: SearchFilters;
  classes: Classroom[];
  teacher: boolean;
  owner: string;
  error?: string;
  fieldErrors?: SearchFieldErrors;
}) {
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<{
    kind: RecordKind;
    records: Pick<LearningRecord, "id" | "title">[];
  } | null>(null);
  function toggleRecord(record: LearningRecord, checked: boolean) {
    setSelection(current => {
      if (current && current.kind !== record.kind) return current;
      const records = current?.records ?? [];
      const remaining = checked
        ? records.some(item => item.id === record.id) || records.length >= exportSelectionLimit
          ? records : [...records, { id: record.id, title: record.title }]
        : records.filter(item => item.id !== record.id);
      return remaining.length ? { kind: record.kind, records: remaining } : null;
    });
  }
  const invalid = (field: keyof SearchFieldErrors) => ({
    "aria-labelledby": `search-${field}-label`,
    "aria-invalid": fieldErrors[field] ? true as const : undefined,
    "aria-describedby": fieldErrors[field] ? `search-${field}-error` : undefined,
  });
  const showError = (field: keyof SearchFieldErrors) => fieldErrors[field] &&
    <span className="form-help" id={`search-${field}-error`}>{fieldErrors[field]}</span>;
  async function download(kind: RecordKind, ids: string[], format: "docx" | "csv") {
    if (busy || !ids.length) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-bookforest-actor": owner },
        body: JSON.stringify({
          kind: kind === "draft" ? "drafts" : kind,
          ids,
          classroom: filters.classroom || undefined,
          format,
          requestId: crypto.randomUUID(),
          title: "책숲 · 선택한 기록",
        }),
      });
      if (!r.ok) throw Error((await r.json()).error ?? "저장하지 못했어요.");
      const url = URL.createObjectURL(await r.blob()),
        a = document.createElement("a");
      a.href = url;
      a.download = "책숲-검색기록." + format;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setMessage(`선택한 기록 ${ids.length}건의 ${format === "docx" ? "Word" : "CSV"} 사본을 저장했어요.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "연결을 확인해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="insights-page">
      <h2>기록 검색</h2>
      <p>
        {teacher
          ? "담당 학급의 독서·제출 버전을"
          : "나의 독서·초안·제출 버전을"}
        날짜·상태·검색어로 찾습니다. 검색어는 제목·본문·책 정보·학생 표시 이름에
        포함된 글자를 그대로 찾습니다.
      </p>
      {teacher && (
        <p className="form-help">
          제출 전 학생 초안은 학생 본인만 볼 수 있어요.
        </p>
      )}
      <form action="/hub" className="record-filters">
        <input type="hidden" name="tab" value="search" />
        <input type="hidden" name="classroom" value={filters.classroom} />
        <label className="field">
          <span id="search-kind-label">기록 종류</span>
          <select name="kind" defaultValue={filters.kind} {...invalid("kind")}>
            <option value="">모두</option>
            <option value="reading">독서 기록</option>
            <option value="writing">제출한 글 · 모든 버전</option>
            {!teacher && <option value="draft">작성 중인 초안</option>}
          </select>
          {showError("kind")}
        </label>
        <label className="field">
          <span id="search-q-label">검색어</span>
          <input
            name="q"
            defaultValue={filters.q}
            maxLength={100}
            placeholder="책·글 제목, 문장, 학생 이름"
            {...invalid("q")}
          />
          {showError("q")}
        </label>
        <label className="field">
          <span id="search-from-label">시작 날짜</span>
          <input name="from" type="date" defaultValue={filters.from} {...invalid("from")} />
          {showError("from")}
        </label>
        <label className="field">
          <span id="search-to-label">끝 날짜</span>
          <input name="to" type="date" defaultValue={filters.to} {...invalid("to")} />
          {showError("to")}
        </label>
        <label className="field">
          <span id="search-status-label">상태</span>
          <select name="status" defaultValue={filters.status} {...invalid("status")}>
            <option value="">모든 상태</option>
            {Object.entries(recordStatus).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          {showError("status")}
        </label>
        {filters.student && (
          <label className="field">
            선택된 학생
            <input type="hidden" name="student" value={filters.student} />
            <span>현황판에서 선택한 학생의 기록만 표시 중</span>
            <Link href={searchHref(filters, { student: "", page: 1 })}>
              학생 조건 해제
            </Link>
          </label>
        )}
        <div className="button-row">
          <button className="button button-primary">기록 찾기</button>
          <Link className="button button-outline" href={searchHref(filters, { q: "", from: "", to: "", kind: "", status: "", student: "", page: 1 })}>
            조건 초기화
          </Link>
        </div>
      </form>
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="notice">
          {message}
        </p>
      )}
      {data && (
        <>
          <p role="status">
            전체 {data.total}건 · {data.page}페이지 · 한 페이지 25건
          </p>
          {(data.rows.length > 0 || selection) && <section className="panel" aria-labelledby="search-export-heading">
            <h3 id="search-export-heading">선택한 기록 내보내기</h3>
            <p role="status">선택한 검색 기록 {selection?.records.length ?? 0}건</p>
            <p className="form-help">같은 종류의 기록을 여러 페이지에서 골라 한 파일로 저장할 수 있어요.</p>
            {selection && <>
              <details>
                <summary>선택 목록 · {recordLabels[selection.kind]}</summary>
                <ol>{selection.records.map(record => <li key={record.id}>{record.title || "제목 없는 기록"}</li>)}</ol>
              </details>
              <div className="button-row">
                <button type="button" className="button button-primary" disabled={busy}
                  onClick={() => void download(selection.kind, selection.records.map(record => record.id), "docx")}>선택 기록 Word 저장</button>
                <button type="button" className="button button-outline" disabled={busy}
                  onClick={() => void download(selection.kind, selection.records.map(record => record.id), "csv")}>선택 기록 CSV 저장</button>
                <button type="button" className="button button-outline" disabled={busy} onClick={() => setSelection(null)}>선택 모두 해제</button>
              </div>
            </>}
          </section>}
          {!data.rows.length && (
            <p className="hub-empty">
              이 조건에 맞는 기록이 없어요. 날짜와 검색어를 바꿔 보세요.
            </p>
          )}
          {data.rows.map((r) => (
            <article className="panel search-record" key={r.kind + r.id}>
              <small>
                {recordLabels[r.kind]} · {r.recorded_on} ·{" "}
                {recordStatus[r.status]} · {r.version}
                {r.kind === "writing" ? "번째 글" : "번째 저장"}
              </small>
              <h3>{r.title || "제목 없는 초안"}</h3>
              <p>
                {teacher ? r.student_name + " · " : ""}
                {classes.find((c) => c.id === r.classroom_id)?.name} ·{" "}
                {r.activity}
              </p>
              <RecordBody record={r} owner={owner} />
              <label className="hub-check">
                <input type="checkbox" aria-label={`${r.title || "제목 없는 기록"} 내보내기 선택`}
                  checked={selection?.kind === r.kind && selection.records.some(record => record.id === r.id)}
                  disabled={busy || !!(selection && (selection.kind !== r.kind ||
                    (selection.records.length >= exportSelectionLimit && !selection.records.some(record => record.id === r.id))))}
                  onChange={event => toggleRecord(r, event.target.checked)} />
                이 기록 내보내기에 담기
              </label>
              <div className="button-row">
                <button
                  disabled={!!busy}
                  className="button button-outline"
                  onClick={() => void download(r.kind, [r.id], "docx")}
                >
                  Word 사본 저장
                </button>
                {r.assignment_id && (
                  <Link
                    className="text-link"
                    href={
                      teacher
                        ? "/hub?tab=review"
                        : `/app/work/${r.assignment_id}`
                    }
                  >
                    {teacher ? "교사 확인함" : "미션·피드백 보기"} →
                  </Link>
                )}
              </div>
            </article>
          ))}
          <nav className="hub-row" aria-label="검색 결과 페이지">
            {data.page > 1 && (
              <Link
                className="button button-outline"
                href={searchHref(filters, { page: data.page - 1 })}
                prefetch={false}
              >
                이전 결과
              </Link>
            )}
            <span>{data.total}건</span>
            {data.page * data.pageSize < data.total && (
              <Link
                className="button button-outline"
                href={searchHref(filters, { page: data.page + 1 })}
                prefetch={false}
              >
                다음 결과
              </Link>
            )}
          </nav>
        </>
      )}
    </section>
  );
}
