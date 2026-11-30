"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Classroom } from "@/lib/data";
import { reviewBatchDraftContext, reviewFilters, type ReviewDraftTarget, type ReviewFilters, type ReviewState } from "@/lib/learning-queues";
import { feedbackStarters } from "@/lib/participation";
import { Field } from "@/components/hub/shared";
import { useTeacherWorkDraft, TeacherWorkDraftNotice } from "@/components/teacher-work-draft";
import { ParticipationForm, TextArea, value } from "./form";
import { ReviewHistory } from "./review-history";
import { ReviewReceipts } from "./review-receipts";
import { RecordText, RecordTextContent, type RecordTextData } from "./record-text";
import { LearningReadIssue } from "./learning-read-issue";

type ReviewMode = "one" | "batch";

export function ReviewQueue({
  state,
  classes,
  showClassFilter = true,
  basePath = "/hub?tab=review",
  owner,
  focused,
}: {
  state: ReviewState;
  classes: Classroom[];
  showClassFilter?: boolean;
  basePath?: string;
  owner: string;
  focused?: RecordTextData & { id: string };
}) {
  const router = useRouter();
  const params = useSearchParams();
  const [lastLoaded, setLastLoaded] = useState(state);
  if (state.issue !== "unavailable" && lastLoaded !== state) setLastLoaded(state);
  const surface = state.issue === "unavailable" ? lastLoaded : state;
  const { kind, rows, page, filters } = surface;
  const classId = surface.classroom ?? "";
  const href = (reviewKind = kind, classroom = classId, reviewPage = page, next: ReviewFilters = filters) => {
    const query = new URLSearchParams({ reviewKind, classroom, reviewPage: String(reviewPage) });
    if (next.student) query.set("reviewStudent", next.student);
    if (next.waitDays) query.set("reviewWaitDays", String(next.waitDays));
    if (reviewKind === "writing" && next.mission) query.set("reviewMission", next.mission);
    if (reviewKind === "writing" && next.version !== "all") query.set("reviewVersion", next.version);
    return basePath + "&" + query;
  };
  const filterActive = !!(filters.student || filters.mission || filters.waitDays || filters.version !== "all");

  const [mode, setMode] = useState<ReviewMode>("one");
  const [currentId, setCurrentId] = useState<string | undefined>(() => focused?.id ?? params.get("reviewRecord") ?? undefined);
  const [selected, setSelected] = useState<string[]>([]);
  const [read, setRead] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [handled, setHandled] = useState<string[]>([]);
  const [body, setBody] = useState("");
  const [targets, setTargets] = useState<string[] | null>(null);
  const [targetError, setTargetError] = useState(false);
  const [targetResult, setTargetResult] = useState<ReviewDraftTarget[]>([]);
  const [decision, setDecision] = useState("completed");
  const [notice, setNotice] = useState("");
  const [nextRecord, setNextRecord] = useState<string>();
  const [pendingReview, setPendingReview] = useState<{ record?: ReviewState["rows"][number] } | null>(null);
  const sending = pendingReview !== null;
  const detailRef = useRef<HTMLHeadingElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const queue = rows.filter(row => !handled.includes(row.id));
  const offPage = targetResult.flatMap(item => item.state === "pending" &&
    selected.includes(item.id) && !queue.some(row => row.id === item.id) ? [item.row] : []);
  const reviewable = [...queue, ...offPage];
  const current = mode === "one" ? queue.find(row => row.id === currentId) ?? pendingReview?.record : undefined;
  const batchDraft = reviewBatchDraftContext(surface.classroom, kind, page, filters);

  const draft = useTeacherWorkDraft({
    owner,
    scope: "review",
    context: current
      ? { classroom: current.classroom_id, kind, record: current.id }
      : batchDraft.context,
    previousContext: current ? undefined : batchDraft.previous,
    payload: { selected, body, decision },
    enabled: selected.length > 0,
    apply: payload => {
      const ids = Array.isArray(payload.selected) ? payload.selected.filter((id): id is string => typeof id === "string") : [];
      const requested = current ? ids.filter(id => current.id === id) : ids;
      if (!current && ids.length) {
        setMode("batch");
        selectRecord(undefined);
      }
      const restored = {
        selected: requested,
        body: typeof payload.body === "string" ? payload.body : "",
        decision: payload.decision === "revision_requested" ? "revision_requested" : "completed",
      };
      setSelected(requested);
      setBody(restored.body);
      setDecision(restored.decision);
      checkTargets(requested);
      if (ids.length) return restored;
    },
  });

  useEffect(() => {
    if (!targets?.length) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ kind, classroom: classId });
    targets.forEach(id => query.append("id", id));
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    void (async () => {
      try {
        const response = await fetch("/api/review-draft-targets?" + query, {
          cache: "no-store", headers: { "x-bookforest-actor": owner }, signal,
        });
        if (!response.ok) throw Error();
        const items = await response.json() as ReviewDraftTarget[];
        if (controller.signal.aborted) return;
        setTargetResult(items);
        setSelected(items.filter(item => item.state === "pending").map(item => item.id));
        setTargets(null);
      } catch {
        if (!controller.signal.aborted) setTargetError(true);
      }
    })();
    return () => controller.abort();
  }, [targets, owner, classId, kind]);

  useEffect(() => {
    if (currentId) detailRef.current?.focus();
  }, [currentId]);

  useEffect(() => {
    if (notice) resultRef.current?.focus();
  }, [notice, nextRecord]);

  function checkTargets(ids: string[]) {
    setTargets(ids.length ? [...new Set(ids)] : null);
    setTargetError(false);
    setTargetResult([]);
    setRead(new Set());
  }

  function resetInput() {
    setSelected([]);
    setRead(new Set());
    setLoaded(new Set());
    setExpanded(new Set());
    setBody("");
    setDecision("completed");
    checkTargets([]);
  }

  function selectRecord(id: string | undefined) {
    setCurrentId(id);
    if (focused) return;
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("reviewRecord", id);
    else url.searchParams.delete("reviewRecord");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }

  function showRecord(id: string) {
    if (id === currentId || sending || !draft.confirmLeave()) return;
    resetInput();
    setNotice("");
    selectRecord(id);
  }

  function openList() {
    if (sending || !draft.confirmLeave()) return;
    resetInput();
    selectRecord(undefined);
    requestAnimationFrame(() => {
      if (currentId) document.getElementById("review-select-" + currentId)?.focus();
    });
  }

  function markRead(id: string, checked: boolean) {
    updateMembership(setRead, id, checked);
    setSelected(old => checked ? [...new Set([...old, id])] : old.filter(value => value !== id));
  }
  const readyToRead = (id: string) => id === focused?.id || loaded.has(id);
  const contentReady = useCallback((id: string, ready: boolean) => {
    updateMembership(setLoaded, id, ready);
    if (!ready) updateMembership(setRead, id, false);
  }, []);

  const result = notice && (
    <div className="notice review-result" ref={resultRef} tabIndex={-1}>
      <p role="status">{notice}</p>
      {nextRecord && queue.some(row => row.id === nextRecord) && (
        <button type="button" className="button button-outline" onClick={() => {
          if (mode === "one") showRecord(nextRecord);
          else {
            const details = document.getElementById("review-" + nextRecord);
            if (details instanceof HTMLDetailsElement) {
              details.open = true;
              details.querySelector("summary")?.focus();
            }
          }
        }}>다음 기록 보기</button>
      )}
    </div>
  );

  const paging = (
    <div className="button-row" aria-label="검토 목록 페이지">
      <button type="button" className="button button-outline" disabled={sending || page <= 1}
        onClick={() => { if (draft.confirmLeave()) router.push(href(kind, classId, page - 1)); }}>
        이전 묶음
      </button>
      <span>{page}묶음 · 전체 {state.total}건</span>
      <button type="button" className="button button-outline" disabled={sending || page * 20 >= state.total}
        onClick={() => { if (draft.confirmLeave()) router.push(href(kind, classId, page + 1)); }}>
        다음 묶음
      </button>
    </div>
  );

  const isBatch = mode === "batch";
  const targetNotices = [
    { state: "processed", label: "이미 검토를 마친 기록" },
    { state: "superseded", label: "새 제출판이 있는 기록" },
    { state: "unavailable", label: "현재 검토할 수 없는 기록" },
  ].flatMap(({ state, label }) => {
    const count = targetResult.filter(item => item.state === state).length;
    return count ? [label + " " + count + "건"] : [];
  });
  const restoreNotice = targets ? (
    <div className="notice" role={targetError ? "alert" : "status"}>
      {targetError ? <>
        <p>저장한 검토 대상의 상태를 확인하지 못했어요. 피드백 문구는 유지돼요.</p>
        <button type="button" className="button button-outline" onClick={() => checkTargets(targets)}>
          검토 대상 다시 확인
        </button>
      </> : <p>저장한 검토 대상의 현재 상태를 확인하고 있어요.</p>}
    </div>
  ) : targetNotices.length > 0 && (
    <p className="notice" role="status">
      {targetNotices.join(" · ")}을 제외했어요. 남은 기록을 읽고 다시 확인해 주세요.
    </p>
  );
  const controls = selected.length > 0 && (
    <section className="review-controls" aria-label={isBatch ? "일괄 검토 입력" : "이 기록 검토 입력"}>
      <h3>{isBatch ? `선택한 ${selected.length}건 처리` : "검토 결과 남기기"}</h3>
      <ParticipationForm
        key={kind + selected.join(",")}
        command="review_batch"
        reviewReceipt={{ owner, count: selected.length }}
        label={kind === "reading" ? "읽은 기록 확인·보상 반영"
          : isBatch ? "선택한 최신 글 검토 완료"
          : decision === "revision_requested" ? "고쳐쓰기 피드백 보내기" : "이 글 확인 완료"}
        disabled={draft.blocked || !!targets || selected.some(id => !read.has(id) || !readyToRead(id) || !reviewable.some(row => row.id === id))}
        onBusyChange={busy => setPendingReview(busy ? { record: current } : null)}
        onReviewChanged={() => checkTargets(selected)}
        onSuccess={async () => {
          await draft.clear();
          const action = kind === "reading" ? "독서 기록 확인을 마쳤어요."
            : decision === "completed" ? "작품을 완료했어요." : "글에 고쳐쓰기 피드백을 전했어요.";
          setNotice(selected.length + "건의 " + action);
          const last = queue.findLastIndex(row => selected.includes(row.id));
          const remaining = queue.slice(last + 1).find(row => !selected.includes(row.id))
            ?? queue.find(row => !selected.includes(row.id));
          setNextRecord(remaining?.id);
          setHandled(previous => [...previous, ...selected]);
          selectRecord(undefined);
          resetInput();
        }}
        payload={() => ({
          items: selected.map(id => ({ id, kind, read: read.has(id) && readyToRead(id) })),
          body,
          decision: kind === "reading" ? "completed" : decision,
        })}
      >
        {kind === "writing" && (
          <>
            <label className="field">
              피드백 문구 불러오기
              <select defaultValue="" onChange={event => { if (event.target.value) setBody(event.target.value); }}>
                <option value="">문구를 고른 뒤 학생에 맞게 수정하세요</option>
                {[...feedbackStarters, ...state.presets.map(p => p.body)].map((item, index) => (
                  <option key={index} value={item}>{item.slice(0, 55)}</option>
                ))}
              </select>
            </label>
            {isBatch && <p className="form-help">선택한 학생 모두에게 같은 피드백을 보냅니다.</p>}
            <label className="field">
              피드백
              <textarea value={body} onChange={event => setBody(event.target.value)} required maxLength={2000} rows={4} />
            </label>
            <label className="field">
              검토 결과
              <select value={decision} onChange={event => setDecision(event.target.value)}>
                <option value="completed">작품 완료</option>
                <option value="revision_requested">피드백을 읽고 고쳐 쓰기</option>
              </select>
            </label>
          </>
        )}
      </ParticipationForm>
    </section>
  );

  function recordTitle(row: ReviewState["rows"][number]) {
    return row.student_name + " · " + row.title + (row.version ? ` · ${row.version}번째 글` : " · 독서 기록");
  }

  const detail = current && (
    <section key={current.id} className="panel review-card review-detail" aria-labelledby="review-detail-heading">
      {!focused && <button type="button" className="button button-outline" disabled={sending} onClick={openList}>목록으로 돌아가기</button>}
      <h3 id="review-detail-heading" ref={detailRef} tabIndex={-1}>{recordTitle(current)}</h3>
      {current.mission_title && <p className="form-help">미션 · {current.mission_title}</p>}
      {focused ? <RecordTextContent data={focused} /> : <RecordText id={current.id} classroom={current.classroom_id}
        owner={owner} kind={kind} onReady={contentReady} />}
      {kind === "writing" && <ReviewHistory submission={current.id} />}
      <label className="hub-check">
        <input type="checkbox" checked={selected.includes(current.id) && read.has(current.id)}
          disabled={sending || !!targets || draft.blocked || !readyToRead(current.id)}
          onChange={event => markRead(current.id, event.target.checked)} />
        이 기록을 읽고 확인했어요
      </label>
      {controls}
    </section>
  );

  const savedResults = <ReviewReceipts key={owner} owner={owner} disabled={sending}
    writing={state.issue ? undefined : state.totals.writing} reading={state.issue ? undefined : state.totals.reading}
    onConfirmed={() => { if (selected.length) checkTargets(selected); }} />;

  if (state.issue) return (
    <section className="review-queue" data-hub-dirty={draft.unsaved || sending}>
      <h2>학생 기록 확인</h2>
      {savedResults}
      <LearningReadIssue issue={state.issue} resource="검토함" />
    </section>
  );

  if (focused) return (
    <section className="review-queue" data-hub-dirty={draft.unsaved || sending}>
      <h1>학생 기록 확인</h1>
      {savedResults}
      {result}
      {restoreNotice}
      {current && <TeacherWorkDraftNotice draft={draft} />}
      {detail}
    </section>
  );

  return (
    <div className="review-queue" data-hub-dirty={draft.unsaved || sending}>
      <h2>학생 기록 확인</h2>
      {savedResults}
      {result}
      <TeacherWorkDraftNotice draft={draft} />
      {restoreNotice}
      {kind === "writing" && isBatch && selected.length === 0 && body && (
        <div className="notice">
          <label className="field">복원한 피드백 문구
            <textarea rows={4} value={body} readOnly />
          </label>
          <p>검토할 기록을 고르면 이 문구를 이어서 쓸 수 있어요.</p>
        </div>
      )}
      <div className="today-actions">
        <div><strong>{state.totals.writing}</strong><span>새 글·재제출 확인 대기</span></div>
        <div><strong>{state.totals.reading}</strong><span>완독 확인 대기</span></div>
        <div><strong>{state.totals.revision}</strong><span>학생의 고쳐쓰기 기다림</span></div>
      </div>
      <div className="hub-inline">
        <label className="field">
          기록 종류
          <select value={kind} disabled={sending} onChange={event => {
            if (draft.confirmLeave()) router.push(href(event.target.value as ReviewState["kind"], classId, 1));
          }}>
            <option value="writing">글쓰기 · 최신 제출만</option>
            <option value="reading">완독 기록 · 아직 확인하지 않은 것</option>
          </select>
        </label>
        {showClassFilter && (
          <label className="field">
            학급 필터
            <select value={classId} disabled={sending} onChange={event => {
              if (draft.confirmLeave()) router.push(href(kind, event.target.value, 1));
            }}>
              <option value="">진행 중인 담당 학급 전체</option>
              {classes.filter(c => c.term_state !== "archived").map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <details className="review-filters" open={filterActive || undefined}>
        <summary>검토 목록 필터{filterActive ? ` · ${state.total}건` : ""}</summary>
        <form className="record-filters" onSubmit={event => {
          event.preventDefault();
          if (!draft.confirmLeave()) return;
          const fields = new FormData(event.currentTarget);
          const next = reviewFilters({
            reviewStudent: value(fields, "reviewStudent"),
            reviewMission: value(fields, "reviewMission"),
            reviewWaitDays: value(fields, "reviewWaitDays"),
            reviewVersion: value(fields, "reviewVersion"),
          }, kind);
          router.push(href(kind, classId, 1, next));
        }}>
          <label className="field">학생 이름
            <input name="reviewStudent" defaultValue={filters.student} maxLength={80} disabled={sending} />
          </label>
          {kind === "writing" && (
            <>
              <label className="field">미션 제목
                <input name="reviewMission" defaultValue={filters.mission} maxLength={100} disabled={sending} />
              </label>
              <label className="field">제출 구분
                <select name="reviewVersion" defaultValue={filters.version} disabled={sending}>
                  <option value="all">모든 제출</option>
                  <option value="first">첫 제출</option>
                  <option value="revision">재제출</option>
                </select>
              </label>
            </>
          )}
          <label className="field">검토 대기 기간
            <select name="reviewWaitDays" defaultValue={String(filters.waitDays)} disabled={sending}>
              <option value="0">모든 대기 기간</option>
              {[3, 7, 14].map(days => <option key={days} value={days}>{days}일 이상</option>)}
            </select>
          </label>
          <div className="button-row">
            <button className="button button-primary" disabled={sending}>검토 목록 좁히기</button>
            {filterActive && <button type="button" className="button button-outline" disabled={sending}
              onClick={() => { if (draft.confirmLeave()) router.push(href(kind, classId, 1, reviewFilters({}, kind))); }}>
              검토 조건 지우기
            </button>}
          </div>
        </form>
      </details>
      <div className="button-row review-mode" role="group" aria-label="검토 방법">
        {([["one", "한 건씩 보기"], ["batch", "여러 건 선택"]] as const).map(([key, label]) => (
          <button type="button" className="button button-outline" key={key} aria-pressed={mode === key} disabled={sending}
            onClick={() => {
              if (mode === key || !draft.confirmLeave()) return;
              resetInput();
              selectRecord(undefined);
              setNotice("");
              setMode(key);
            }}>{label}</button>
        ))}
      </div>
      {!queue.length && <p className="hub-empty">{filterActive ? "이 조건에 맞는 검토 기록이 없어요." : "현재 묶음에 확인할 기록이 없어요."}</p>}
      {isBatch ? (
        <>
          {reviewable.length > 0 && <p className="form-help">기록을 펼쳐 읽고 표시하면 한 번에 20건까지 처리할 수 있어요.</p>}
          {reviewable.map(row => (
            <article key={row.id} className="review-card">
              {offPage.some(item => item.id === row.id) && <p className="form-help">다른 묶음에서 복원한 기록</p>}
              <details id={"review-" + row.id} onToggle={event => updateMembership(setExpanded, row.id, event.currentTarget.open)}>
                <summary>{recordTitle(row)}</summary>
                {expanded.has(row.id) && <>
                  <RecordText id={row.id} classroom={row.classroom_id} owner={owner} kind={kind} onReady={contentReady} />
                  {row.kind === "writing" && <ReviewHistory submission={row.id} />}
                </>}
              </details>
              <label className="hub-check">
                <input type="checkbox" checked={selected.includes(row.id) && read.has(row.id)}
                  disabled={sending || !!targets || draft.blocked || !readyToRead(row.id) || (!selected.includes(row.id) && selected.length >= 20)}
                  onChange={event => markRead(row.id, event.target.checked)} />
                이 기록을 읽고 확인했어요
              </label>
              {offPage.some(item => item.id === row.id) && <button type="button" className="button button-outline"
                disabled={sending || !!targets || draft.blocked} onClick={() => markRead(row.id, false)}>이 기록 선택 해제</button>}
            </article>
          ))}
          {paging}
          {controls}
        </>
      ) : (
        <div className={current ? "review-single has-record" : "review-single"}>
          <section className="review-list" aria-label="검토할 기록">
            {queue.map(row => (
              <button type="button" className="review-list-record" key={row.id} id={"review-select-" + row.id}
                aria-pressed={current?.id === row.id} disabled={sending} onClick={() => showRecord(row.id)}>
                <strong>{row.title}</strong>
                <span>{row.student_name} · {classes.find(c => c.id === row.classroom_id)?.name}
                  {row.version ? ` · ${row.version}번째 글` : " · 독서 기록"}</span>
              </button>
            ))}
            {paging}
          </section>
          {detail}
        </div>
      )}
      <details className="panel">
        <summary>내 피드백 문구 저장</summary>
        <ParticipationForm command="preset_save" payload={fd => ({ title: value(fd, "title"), body: value(fd, "body") })}
          label="자주 쓰는 문구 저장">
          <Field label="문구 이름" name="title" maxLength={80} />
          <TextArea label="피드백 내용" name="body" />
        </ParticipationForm>
        <p>내 계정에서만 보관하는 문구예요.</p>
      </details>
    </div>
  );
}

function updateMembership(
  set: React.Dispatch<React.SetStateAction<Set<string>>>,
  id: string,
  member: boolean,
) {
  set(current => {
    if (current.has(id) === member) return current;
    const next = new Set(current);
    if (member) next.add(id);
    else next.delete(id);
    return next;
  });
}
