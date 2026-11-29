"use client";

import { LearningReadIssue } from "./learning-read-issue";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { restoreExportSelection } from "@/app/hub/export-selection-actions";
import {
  recordDetailHref,
  recordLabels,
  recordStatus,
  readingRecordStatus,
  searchHref,
  searchRecordElementId,
  type LearningRecord,
  type RecordKind,
  type SearchFieldErrors,
  type SearchFilters,
  type SearchResult,
} from "@/lib/classroom-insights";
import type { Classroom } from "@/lib/data";
import { exportSelectionLimit, type ExportKind } from "@/lib/export-selection";
import { RecordText } from "./record-text";
import { ReadingRecordDates } from "./reading-record-dates";

type SearchSelection = {
  kind: RecordKind;
  records: { id: string; title: string; version?: number }[];
};
const exportKind = (kind: RecordKind) => kind === "draft" ? "drafts" : kind;
const searchKind = (kind: ExportKind): RecordKind => kind === "drafts" ? "draft" : kind;
const selectionTitle = "책숲 · 선택한 기록";
const removedMessage = (count: number) => `현재 내보낼 수 없는 기록 ${count}건을 선택에서 뺐어요. 남은 목록을 확인해 주세요.`;

function selectionSnapshot(selection: SearchSelection, teacher: boolean, savedAt: number) {
  return JSON.stringify({
    kind: exportKind(selection.kind), ids: selection.records.map(item => item.id),
    title: selectionTitle, role: teacher ? "teacher" : "student", savedAt,
  });
}

function RecordBody({ record, owner }: { record: LearningRecord; owner: string }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>기록 펼쳐 읽기</summary>
    {open && <RecordText owner={owner} id={record.id} classroom={record.classroom_id} kind={record.kind} />}
  </details>;
}

export function RecordSearch({
  data,
  filters,
  classes,
  teacher,
  owner,
  error,
  issue,
  fieldErrors = {},
}: {
  data: SearchResult | null;
  filters: SearchFilters;
  classes: Classroom[];
  teacher: boolean;
  owner: string;
  error?: string;
  issue?: import("@/lib/learning-queues").LearningReadIssue;
  fieldErrors?: SearchFieldErrors;
}) {
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [chosenKind, setChosenKind] = useState(filters.kind);
  useEffect(() => setChosenKind(filters.kind), [filters.kind]);
  const [selection, setSelection] = useState<SearchSelection | null>(null);
  const [restoreState, setRestoreState] = useState<"loading" | "ready" | "error">("loading");
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const classroom = filters.classroom;
  const selectionKey = `bookforest:search-selection:${owner}:${classroom}`;
  const selectionHeading = useRef<HTMLHeadingElement>(null);
  const resultsHeading = useRef<HTMLParagraphElement>(null);
  const focusRecord = useSearchParams().get("focusRecord");
  const restoredFocus = useRef<string | null>(null);

  useEffect(() => {
    if (!focusRecord) {
      restoredFocus.current = null;
      return;
    }
    if (!data || restoredFocus.current === focusRecord) return;
    const frame = requestAnimationFrame(() => {
      const visible = data.rows.some(row => searchRecordElementId(row.kind, row.id) === focusRecord);
      const target = (visible ? document.getElementById(focusRecord) : null) ?? resultsHeading.current;
      if (!target) return;
      restoredFocus.current = focusRecord;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [data, focusRecord]);

  useEffect(() => {
    let active = true;
    setRestoreState("loading");
    async function restore() {
      let raw: string | null;
      try { raw = sessionStorage.getItem(selectionKey); } catch { raw = null; }
      if (!raw) return;
      const saved = await restoreExportSelection(owner, classroom, raw);
      if (!active) return;
      if (saved?.status === "unavailable") throw Error("SELECTION_UNAVAILABLE");
      const next = saved?.records.length ? { kind: searchKind(saved.kind), records: saved.records } : null;
      setSelection(next);
      if (saved?.omittedCount) setMessage(removedMessage(saved.omittedCount));
      try {
        if (!next) sessionStorage.removeItem(selectionKey);
        else if (saved?.omittedCount) sessionStorage.setItem(selectionKey, selectionSnapshot(next, teacher, saved.savedAt));
      } catch {}
    }
    void restore().then(() => {
      if (active) setRestoreState("ready");
    }).catch(() => {
      if (active) setRestoreState("error");
    });
    return () => { active = false; };
  }, [classroom, owner, selectionKey, teacher, restoreAttempt]);

  function replaceSelection(next: SearchSelection | null) {
    setSelection(next);
    try {
      if (next) sessionStorage.setItem(selectionKey, selectionSnapshot(next, teacher, Date.now()));
      else sessionStorage.removeItem(selectionKey);
    } catch {}
  }
  function toggleRecord(record: LearningRecord, checked: boolean) {
    if (selection && selection.kind !== record.kind) return;
    const records = selection?.records ?? [];
    if (checked && (records.length >= exportSelectionLimit || records.some(item => item.id === record.id))) return;
    const remaining = checked
      ? [...records, { id: record.id, title: record.title, version: record.kind === "writing" ? record.version : undefined }]
      : records.filter(item => item.id !== record.id);
    replaceSelection(remaining.length ? { kind: record.kind, records: remaining } : null);
  }
  function removeFromSelection(id?: string) {
    if (!selection) return;
    const remaining = id ? selection.records.filter(item => item.id !== id) : [];
    replaceSelection(remaining.length ? { ...selection, records: remaining } : null);
    selectionHeading.current?.focus();
  }
  const invalid = (field: keyof SearchFieldErrors) => ({
    "aria-labelledby": `search-${field}-label`,
    "aria-invalid": fieldErrors[field] ? true as const : undefined,
    "aria-describedby": fieldErrors[field] ? `search-${field}-error` : undefined,
  });
  const showError = (field: keyof SearchFieldErrors) => fieldErrors[field] &&
    <span className="form-help" id={`search-${field}-error`}>{fieldErrors[field]}</span>;
  async function download(kind: RecordKind, ids: string[], format: "docx" | "csv", selected?: SearchSelection) {
    if (busy || !ids.length) return;
    setBusy(true);
    setMessage("");
    try {
      if (selected) {
        const saved = await restoreExportSelection(owner, classroom, selectionSnapshot(selected, teacher, Date.now()));
        if (saved?.status !== "restored") throw Error("선택 목록을 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
        if (saved.omittedCount) {
          replaceSelection(saved.records.length ? { kind, records: saved.records } : null);
          setMessage(removedMessage(saved.omittedCount));
          return;
        }
      }
      const r = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-bookforest-actor": owner },
        body: JSON.stringify({
          kind: exportKind(kind),
          ids,
          classroom: filters.classroom || undefined,
          format,
          requestId: crypto.randomUUID(),
          title: selectionTitle,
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
      <form action="/hub" className="record-filters" key={searchHref(filters, { page: 1 })}>
        <input type="hidden" name="tab" value="search" />
        <input type="hidden" name="classroom" value={filters.classroom} />
        <label className="field">
          <span id="search-kind-label">기록 종류</span>
          <select name="kind" value={chosenKind} onChange={event => setChosenKind(event.target.value as SearchFilters["kind"])} {...invalid("kind")}>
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
        {chosenKind === "reading" && <>
          <label className="field">
            <span id="search-dateBasis-label">독서 날짜 기준</span>
            <select name="dateBasis" defaultValue={filters.dateBasis} {...invalid("dateBasis")}>
              <option value="read">읽은 날</option>
              <option value="created">기록한 날</option>
            </select>
            {showError("dateBasis")}
          </label>
          <label className="field">
            <span id="search-review-label">교사 확인 상태</span>
            <select name="review" defaultValue={filters.review} {...invalid("review")}>
              <option value="">모든 확인 상태</option>
              <option value="pending">완독 · 교사 확인 대기</option>
              <option value="confirmed">교사 확인 완료</option>
            </select>
            {showError("review")}
          </label>
        </>}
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
          <Link className="button button-outline" href={searchHref(filters, { q: "", from: "", to: "", kind: "", status: "", student: "", dateBasis: "read", review: "", page: 1 })}>
            조건 초기화
          </Link>
        </div>
      </form>
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      {issue && <LearningReadIssue issue={issue} resource="검색 결과" />}
      {message && (
        <p role="status" className="notice">
          {message}
        </p>
      )}
      {data && (
        <>
          <p role="status" ref={resultsHeading} tabIndex={-1}>
            전체 {data.total}건 · {data.page}페이지 · 한 페이지 25건
          </p>
          {(data.rows.length > 0 || selection || restoreState !== "ready") && <section className="panel" aria-labelledby="search-export-heading">
            <h3 id="search-export-heading" ref={selectionHeading} tabIndex={-1}>선택한 기록 내보내기</h3>
            {restoreState === "loading" && <p role="status">이전에 고른 기록을 확인하고 있어요.</p>}
            {restoreState === "error" && <div className="notice">
              <p role="status">이전 선택을 불러오지 못했어요.</p>
              <div className="button-row">
                <button type="button" className="button button-outline" onClick={() => setRestoreAttempt(n => n + 1)}>선택 목록 다시 확인</button>
                <button type="button" className="button button-outline" onClick={() => {
                  replaceSelection(null);
                  setRestoreState("ready");
                }}>새로 선택하기</button>
              </div>
            </div>}
            <p role="status">선택한 검색 기록 {selection?.records.length ?? 0}건</p>
            <p className="form-help">같은 종류의 기록을 여러 페이지에서 골라 한 파일로 저장할 수 있어요.</p>
            {selection && <>
              <details>
                <summary>선택 목록 · {recordLabels[selection.kind]}</summary>
                <ol>{selection.records.map(record => {
                  const label = (record.title || "제목 없는 기록") + (record.version ? ` · ${record.version}번째 글` : "");
                  return <li key={record.id}>
                    <span>{label}{" "}</span>
                    <button type="button" className="button button-outline" disabled={busy}
                      aria-label={label + " 선택 해제"} onClick={() => removeFromSelection(record.id)}>선택 해제</button>
                  </li>;
                })}</ol>
              </details>
              <div className="button-row">
                <button type="button" className="button button-primary" disabled={busy}
                  onClick={() => void download(selection.kind, selection.records.map(record => record.id), "docx", selection)}>선택 기록 Word 저장</button>
                <button type="button" className="button button-outline" disabled={busy}
                  onClick={() => void download(selection.kind, selection.records.map(record => record.id), "csv", selection)}>선택 기록 CSV 저장</button>
                <button type="button" className="button button-outline" disabled={busy} onClick={() => removeFromSelection()}>선택 모두 해제</button>
              </div>
            </>}
          </section>}
          {!data.rows.length && (
            <p className="hub-empty">
              이 조건에 맞는 기록이 없어요. 날짜와 검색어를 바꿔 보세요.
            </p>
          )}
          {data.rows.map((r) => (
            <article className="panel search-record" key={r.kind + r.id}
              id={searchRecordElementId(r.kind, r.id)} tabIndex={-1}
              aria-labelledby={searchRecordElementId(r.kind, r.id) + "-heading"}>
              <small>
                {recordLabels[r.kind]} · {r.kind === "reading"
                  ? readingRecordStatus(r.status, r.verified === true)
                  : <>{r.recorded_on} · {recordStatus[r.status]} · {r.version}{r.kind === "writing" ? "번째 글" : "번째 저장"}</>}
              </small>
              <h3 id={searchRecordElementId(r.kind, r.id) + "-heading"}>{r.title || "제목 없는 초안"}</h3>
              <p>
                {teacher ? r.student_name + " · " : ""}
                {classes.find((c) => c.id === r.classroom_id)?.name} ·{" "}
                {r.activity}
              </p>
              {r.kind === "reading" && <p className="form-help"><ReadingRecordDates readOn={r.recorded_on} createdAt={r.created_at} /></p>}
              <RecordBody record={r} owner={owner} />
              <label className="hub-check">
                <input type="checkbox" aria-label={`${r.title || "제목 없는 기록"} 내보내기 선택`}
                  checked={selection?.kind === r.kind && selection.records.some(record => record.id === r.id)}
                  disabled={busy || restoreState !== "ready" || !!(selection && (selection.kind !== r.kind ||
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
                <Link className="text-link" prefetch={false} href={recordDetailHref(r, searchHref(filters))}>
                  {r.kind === "writing" ? "이 제출판·피드백 열기" : "이 기록 열기"} →
                </Link>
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
