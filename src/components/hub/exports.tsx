"use client";
import { GoogleConnectionCheck } from "./google-connection-check";
import { BatchExports } from "./batch-exports";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type MouseEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { ExportList, HubData } from "@/lib/hub-data";
import { Empty, Panel } from "./shared";
import { googleCallbackNotice } from "@/lib/google-errors";
import {
  exportKind,
  exportReturnKey,
  exportSelectionKey,
  exportSelectionLimit,
  readExportReturn,
  type ExportKind,
} from "@/lib/export-selection";
import { restoreExportSelection } from "@/app/hub/export-selection-actions";
import { hubHref } from "@/lib/hub-navigation";

type ExportMethod = "file" | "google" | "batch";
type SelectedRecord = { id: string; title: string };
const defaultTitle = "나의 책숲 기록";

export function Exports({
  data,
  list,
  google,
  googleNotice,
}: {
  data: HubData;
  list: ExportList;
  google: { configured: boolean; connected: boolean };
  googleNotice?: string;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const requestedMethod = params.get("exportMode");
  const requestedKind = params.get("exportKind");
  const teacher = data.profile.role === "teacher";
  const { kind, rows, hasNext } = list;
  const [interactive, setInteractive] = useState(false);
  useEffect(() => setInteractive(true), []);
  const [isNavigating, startTransition] = useTransition();
  const [selection, setSelection] = useState<{ kind: ExportKind; records: SelectedRecord[] }>({ kind, records: [] }),
    [title, setTitle] = useState(defaultTitle),
    [message, setMessage] = useState(""),
    [url, setUrl] = useState(""),
    [busy, setBusy] = useState(false),
    [includeNames, setIncludeNames] = useState(false);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [requiresReconnect, setRequiresReconnect] = useState(false);
  const connectionNotice = googleCallbackNotice(
    googleNotice,
    google.connected && !requiresReconnect,
  );
  const key = useRef<Record<string, string>>({});
  const selected = selection.kind === kind ? selection.records : [];
  const studentNames = new Map(data.students.map(person => [person.id, person.display_name]));
  const [method, setMethod] = useState<ExportMethod>(() => {
    if (requestedMethod === "batch") return "batch";
    if (teacher && (requestedMethod === "google" || (!requestedMethod && googleNotice === "connected"))) return "google";
    return "file";
  });
  const [batchOpened, setBatchOpened] = useState(method === "batch");
  const classroom = data.selectedClassroom ?? "";
  const owner = data.profile.id;
  const selectionKey = exportSelectionKey(owner, classroom);
  const entry = useRef({
    notice: googleNotice,
    page: data.page,
    kind,
    requestedKind,
    method,
    readableClassrooms: new Set(data.staffClasses?.filter(item => item.read).map(item => item.id)),
  });
  const connectHref = "/api/google/connect?" + new URLSearchParams({ classroom, page: String(data.page), kind });
  useEffect(() => {
    let active = true;
    async function restore() {
      setRestoring(true);
      setRestoreFailed(false);
      try {
        const { notice, page, readableClassrooms } = entry.current;
        const isGoogleReturn = teacher && !!notice;
        const legacyKey = isGoogleReturn ? exportSelectionKey(owner, classroom, page) : null;
        const returnKey = exportReturnKey(owner);
        const scope = notice === "expired" && isGoogleReturn
          ? readExportReturn(sessionStorage.getItem(returnKey), Date.now())
          : null;
        if (isGoogleReturn) sessionStorage.removeItem(returnKey);
        const restoreScope = scope && (!scope.classroom || readableClassrooms.has(scope.classroom)) ? scope : null;
        const replacePage = (nextClassroom: string, nextPage: number, nextKind: ExportKind) =>
          startTransition(() => router.replace(hubHref("exports", nextClassroom, {
            google: notice ?? "", page: nextPage, exportMode: entry.current.method, exportKind: nextKind,
          }), { scroll: false }));
        if (restoreScope && restoreScope.classroom !== classroom) {
          replacePage(restoreScope.classroom, restoreScope.page, exportKind(restoreScope.kind, teacher));
          return;
        }
        const stored = sessionStorage.getItem(selectionKey);
        const raw = stored ?? (legacyKey && sessionStorage.getItem(legacyKey));
        if (!raw) return;
        const saved = await restoreExportSelection(owner, classroom, raw);
        if (!active) return;
        if (saved?.status === "unavailable") {
          setRestoreFailed(true);
          return;
        }
        if (legacyKey && !stored) sessionStorage.removeItem(legacyKey);
        if (!saved) {
          sessionStorage.removeItem(selectionKey);
          return;
        }
        if (!isGoogleReturn && entry.current.requestedKind && saved.kind !== entry.current.kind) return;
        const nextPage = restoreScope?.page ?? page;
        if (saved.kind !== entry.current.kind || nextPage !== page) replacePage(classroom, nextPage, saved.kind);
        setSelection({ kind: saved.kind, records: saved.records });
        setTitle(saved.title);
        setSavedAt(saved.savedAt);
        setIncludeNames(false);
        key.current = {};
        setMessage(saved.omitted
          ? "지금 내보낼 수 있는 기록을 불러왔어요. 선택 목록을 확인해 주세요."
          : "이전에 선택한 기록과 제목을 불러왔어요.");
      } catch {
        if (active) setRestoreFailed(true);
      } finally {
        if (active) setRestoring(false);
      }
    }
    void restore();
    return () => { active = false; };
  }, [classroom, owner, router, selectionKey, teacher, restoreAttempt]);

  useEffect(() => {
    if (restoring || restoreFailed || isNavigating || selection.kind !== kind || savedAt === null) return;
    try {
      if (!selection.records.length && title === defaultTitle) sessionStorage.removeItem(selectionKey);
      else sessionStorage.setItem(selectionKey, JSON.stringify({
        kind, title, role: teacher ? "teacher" : "student",
        ids: selection.records.map(record => record.id), savedAt,
      }));
    } catch {}
  }, [kind, selection, teacher, title, savedAt, restoring, restoreFailed, isNavigating, selectionKey]);

  function editSelection() {
    setRestoreFailed(false);
    setSavedAt(Date.now());
    key.current = {};
  }

  function rememberSelection(event: MouseEvent<HTMLAnchorElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || kind === "drafts") return;
    try {
      const timestamp = Date.now();
      sessionStorage.setItem(selectionKey, JSON.stringify({
        kind, title, role: "teacher", ids: selected.map(record => record.id), savedAt: timestamp,
      }));
      sessionStorage.setItem(exportReturnKey(owner), JSON.stringify({ classroom, page: data.page, kind, savedAt: timestamp }));
    } catch {}
  }
  async function download(format: string) {
    if (busy) return;
    if (!selected.length) {
      setMessage("내보낼 기록을 먼저 선택해 주세요.");
      return;
    }
    const printWindow =
      format === "print" ? window.open("about:blank", "_blank") : null;
    setBusy(true);
    setMessage("");
    setUrl("");
    key.current[format] ??= crypto.randomUUID();
    try {
      const response = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-bookforest-actor": owner },
        body: JSON.stringify({
          kind,
          ids: selected.map(record => record.id),
          classroom: classroom || undefined,
          title,
          format,
          requestId: key.current[format],
          includeNames,
        }),
      });
      if (!response.ok) {
        const error = await response.json();
        if (error.requiresReconnect === true) setRequiresReconnect(true);
        throw new Error(error.error ?? "내보내지 못했어요.");
      }
      if (format.startsWith("google-")) {
        const result = await response.json();
        setUrl(result.url);
        setMessage("Google 파일을 만들었어요. 아래 링크에서 열 수 있습니다.");
      } else {
        const blob = await response.blob();
        const href = URL.createObjectURL(blob);
        if (format === "print" && printWindow) {
          printWindow.location.href = href;
          setMessage(
            "새 창에서 ‘인쇄 · PDF로 저장’을 눌러 PDF 저장을 선택하세요.",
          );
        } else {
          const a = document.createElement("a");
          a.href = href;
          a.download = `${title.replace(/[<>:"/\\|?*]/g, "_")}.${format === "docx" ? "docx" : format === "csv" ? "csv" : "html"}`;
          a.click();
          setMessage(
            format === "print"
              ? "인쇄 창이 차단되어 HTML 파일로 저장했어요. 파일을 열어 인쇄·PDF 저장을 이용하세요."
              : "파일을 저장했어요.",
          );
        }
        setTimeout(() => URL.revokeObjectURL(href), 60000);
      }
    } catch (e) {
      printWindow?.close();
      setMessage(e instanceof Error ? e.message : "연결 상태를 확인해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  function chooseMethod(value: ExportMethod) {
    setMethod(value);
    if (value === "batch") setBatchOpened(true);
    const next = new URL(window.location.href);
    next.searchParams.set("exportMode", value);
    window.history.replaceState(null, "", next.pathname + next.search + next.hash);
  }

  function chooseKind(value: ExportKind) {
    setSelection({ kind: value, records: [] });
    setMessage("");
    setUrl("");
    editSelection();
    startTransition(() => router.push(hubHref("exports", classroom, { exportMode: method, exportKind: value }), { scroll: false }));
  }

  function selectRecord(record: SelectedRecord, chosen: boolean) {
    setSelection(old => {
      const records = old.kind === kind ? old.records : [];
      if (!chosen) return { kind, records: records.filter(item => item.id !== record.id) };
      if (records.length >= exportSelectionLimit || records.some(item => item.id === record.id)) return old;
      return { kind, records: [...records, { id: record.id, title: record.title }] };
    });
    editSelection();
  }

  async function disconnect(revoke: boolean) {
    if (busy || (revoke && !window.confirm("책숲의 Google 접근 권한을 회수할까요? 다른 브라우저에서도 다시 승인이 필요할 수 있습니다."))) return;
    setBusy(true);
    try {
      const response = await fetch("/api/google/disconnect", {
        method: "POST",
        ...(revoke ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revoke: true }) } : {}),
      });
      if (!response.ok) throw Error((await response.json()).error ?? "Google 연결 상태를 바꾸지 못했어요.");
      setUrl("");
      setMessage(revoke ? "Google 접근 권한을 회수했어요." : "이 브라우저의 Google 연결을 해제했어요.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Google 연결 상태를 확인해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  const methods = [
    { value: "file", label: "파일 저장" },
    ...(teacher ? [{ value: "google", label: "Google Drive" }] as const : []),
    { value: "batch", label: teacher ? "학급 묶음" : "기간별 묶음" },
  ] as const;
  const canSelect = interactive && !busy && !restoring && !isNavigating;
  const canDownload = canSelect && selected.length > 0 && !!title.trim();
  return (
    <>
      <Panel title="기록·글 내보내기">
        <fieldset className="export-methods" disabled={!canSelect}>
          <legend>저장 방법</legend>
          {methods.map(({ value, label }) => (
            <label key={value}>
              <input type="radio" name="export-method" checked={method === value} onChange={() => chooseMethod(value)} />
              {label}
            </label>
          ))}
        </fieldset>
        <Link className="text-link" href="/account/records" prefetch={false}>내보낸 사본의 보관·삭제 확인 →</Link>
        {connectionNotice && <p className="notice" role="status">{connectionNotice}</p>}
        {method !== "batch" && (
          <div id="file-export-choice" className="export-workspace" tabIndex={-1}>
            <div>
              <label className="field">
                기록 종류
                <select disabled={!canSelect} value={kind} onChange={e => chooseKind(e.target.value as ExportKind)}>
                  <option value="reading">독서 기록장</option>
                  <option value="writing">제출한 글 · 완료 작품</option>
                  {!teacher && <option value="drafts">작성 중인 글 · 내 초안</option>}
                </select>
              </label>
              {isNavigating && <p role="status">선택한 종류의 기록을 읽고 있어요…</p>}
              {!rows.length ? <Empty>아직 내보낼 기록이 없습니다.</Empty> : (
                <div className="export-record-list" role="region" aria-label="내보낼 기록 선택" tabIndex={0}>
                  {rows.map(row => {
                    const position = selected.findIndex(item => item.id === row.id);
                    return (
                      <label className="hub-check hub-record" key={row.id}>
                        <input type="checkbox" disabled={!canSelect || (position < 0 && selected.length >= exportSelectionLimit)}
                          checked={position >= 0} onChange={event => selectRecord(row, event.target.checked)} />
                        {position >= 0 && <strong>{position + 1}.</strong>}
                        <span>
                          {row.title}
                          <small> · {row.meta}{teacher ? ` · ${studentNames.get(row.student) ?? "학생"}` : ""}</small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
              {!restoring && (data.page > 1 || hasNext) && (
                <nav className="hub-row export-pages" aria-label="내보낼 기록 페이지">
                  {data.page > 1 && (
                    <Link className="button button-outline" scroll={false} prefetch={false}
                      href={hubHref("exports", classroom, { page: data.page - 1, exportKind: kind, exportMode: method })}>이전 기록</Link>
                  )}
                  <p aria-current="page">{data.page}페이지</p>
                  {hasNext && (
                    <Link className="button button-outline" scroll={false} prefetch={false}
                      href={hubHref("exports", classroom, { page: data.page + 1, exportKind: kind, exportMode: method })}>다음 기록</Link>
                  )}
                </nav>
              )}
            </div>
            <section className="export-confirm" aria-labelledby="export-summary-heading">
              <h3 id="export-summary-heading">내보내기 설정</h3>
              <p role="status"><strong>선택한 기록 {selected.length}건</strong></p>
              {selected.length >= exportSelectionLimit && <p className="form-help">한 파일에 기록을 최대 {exportSelectionLimit}건 담을 수 있어요.</p>}
              {selected.length > 0 && (
                <details className="export-selection">
                  <summary>선택 목록 · 파일에 담기는 순서</summary>
                  <ol>
                    {selected.map(record => (
                      <li key={record.id}>
                        <span>{record.title}</span>
                        <button type="button" className="button button-outline" disabled={!canSelect}
                          aria-label={`${record.title} 선택 해제`} onClick={() => selectRecord(record, false)}>선택 해제</button>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
              {restoring && <p role="status">이전에 선택한 기록을 확인하고 있어요…</p>}
              {restoreFailed && (
                <p role="status">
                  이전 선택을 불러오지 못했어요.{" "}
                  <button type="button" className="button button-outline" disabled={!canSelect}
                    onClick={() => setRestoreAttempt(attempt => attempt + 1)}>이전 선택 다시 불러오기</button>
                </p>
              )}
              <label className="field">
                기록장·작품집 제목
                <input disabled={!canSelect} value={title} maxLength={100} required
                  onChange={(e) => { setTitle(e.target.value); editSelection(); }} />
              </label>
              <label className="hub-check">
                <input type="checkbox" disabled={!canSelect} checked={includeNames}
                  onChange={(e) => { setIncludeNames(e.target.checked); key.current = {}; }} />
                파일에 작성자 표시 이름 포함
              </label>
              {method === "file" && (
                <div className="button-row">
                  <button className="button button-primary" disabled={!canDownload} onClick={() => void download("docx")}>Word 파일 저장</button>
                  <button className="button button-outline" disabled={!canDownload} onClick={() => void download("print")}>인쇄·PDF 저장</button>
                  <button className="button button-outline" disabled={!canDownload} onClick={() => void download("csv")}>표로 저장 · CSV</button>
                </div>
              )}
              {method === "google" && (
                <>
                  <p className="form-help">연결한 교사의 드라이브 ‘책숲 기록’ 폴더에 저장합니다.</p>
                  {!google.configured ? (
                    <p className="notice">학교의 Google 연결을 준비하고 있어요.</p>
                  ) : !google.connected || requiresReconnect ? (
                    <a className="button button-primary" aria-disabled={!canSelect} href={canSelect ? connectHref : undefined} onClick={rememberSelection}>
                      {requiresReconnect ? "Google 계정 다시 연결" : "교사 Google 계정 연결"}
                    </a>
                  ) : (
                    <>
                      <div className="button-row">
                        <button className="button button-primary" disabled={!canDownload} onClick={() => void download("google-docs")}>Google Docs로 저장</button>
                        <button className="button button-outline" disabled={!canDownload} onClick={() => void download("google-sheets")}>Google Sheets로 저장</button>
                      </div>
                      <details className="export-connection">
                        <summary>Google 연결 관리</summary>
                        <GoogleConnectionCheck />
                        <div className="button-row">
                          {canSelect && <a className="button button-outline" href={connectHref} onClick={rememberSelection}>Google 계정 다시 연결</a>}
                          <button className="button button-outline" disabled={busy} onClick={() => void disconnect(false)}>이 브라우저 연결 해제</button>
                          <button className="button button-outline" disabled={busy} onClick={() => void disconnect(true)}>Google 접근 권한 회수</button>
                        </div>
                      </details>
                    </>
                  )}
                  <button type="button" className="button button-outline" disabled={busy} onClick={() => chooseMethod("file")}>파일 저장으로 바꾸기</button>
                </>
              )}
              {busy && <p role="status">요청을 처리하고 있어요…</p>}
              {message && <p role="status">{message}</p>}
              {method === "google" && url && (
                <a className="button button-outline" href={url} target="_blank" rel="noopener noreferrer">만든 Google 파일 열기</a>
              )}
            </section>
          </div>
        )}
      </Panel>
      {(batchOpened || method === "batch") && (
        <div hidden={method !== "batch"}>
          <BatchExports owner={data.profile.id} teacher={teacher} classes={data.availableClasses ?? data.classes} selected={classroom} />
        </div>
      )}
    </>
  );
}
