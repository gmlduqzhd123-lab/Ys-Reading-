"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  studentWorkshopActivityStatuses,
  type ClassroomToolState,
  type ClassActivity,
  type ActivityAnswer,
  type StudentWorkshopActivityPage,
} from "@/lib/classroom-tools";
import { formatOperationsDate } from "@/lib/operations";
import { downloadActivity } from "@/lib/activity-print";
import { useToolAction } from "./use-tool-action";
import { feedbackStarters } from "@/lib/participation";

import { useWorkshopDraft, WorkshopDraftNotice } from "./work-draft";
import { workshopDraftPayloads } from "@/lib/workshop-operations";
import { ActivitySchedule } from "./schedule";
import { WorkshopListControls } from "./list-controls";
import { ActivitySubmissionRecovery, useActivitySubmissionRecovery } from "./activity-submission-recovery";
function StudentActivity({
  owner,
  classroom,
  activity,
  previous,
  archived,
  resumeDraft,
  receiptConfirmation,
  onReceiptConfirmed,
}: {
  owner: string;
  classroom: string;
  activity: ClassActivity;
  previous?: ActivityAnswer;
  archived: boolean;
  resumeDraft: boolean;
  receiptConfirmation?: string;
  onReceiptConfirmed: (message: string) => void;
}) {
  const action = useToolAction(owner, classroom),
    [answers, setAnswers] = useState<Record<string, string | number>>(
      previous?.status === "revision_requested" ? previous.answers : {},
    ),
    [step, setStep] = useState(0),
    [focusQuestion, setFocusQuestion] = useState(false),
    [sent, setSent] = useState(false),
    quiz = activity.snapshot.kind === "quiz",
    questions = activity.snapshot.questions,
    closed =
      archived ||
      !activity.active ||
      (activity.due_at && Date.parse(activity.due_at) <= Date.now()),
    locked = sent || (!!previous && previous.status !== "revision_requested");
  const questionLegend = useRef<HTMLLegendElement>(null);
  function moveToQuestion(index: number) {
    setStep(index);
    setFocusQuestion(true);
  }
  const baseVersion = previous?.version ?? 0;
  const submission = useActivitySubmissionRecovery(owner, classroom, activity.id, baseVersion, action.blocked);
  const draft = useWorkshopDraft({
    owner,
    scope: "answer",
    context: {
      classroom,
      activity: activity.id,
      version: baseVersion,
    },
    payload: { answers, step },
    enabled: !locked && !closed,
    resumeOnOpen: resumeDraft,
    apply: (p) => {
      if (!Object.keys(p).length) {
        setAnswers({});
        setStep(0);
        return;
      }
      const v = workshopDraftPayloads.answer.parse(p);
      const ids = new Set(questions.map((q) => q.id));
      if (Object.keys(v.answers).some((id) => !ids.has(id)))
        throw Error("현재 배부한 질문과 일치하지 않아요.");
      setAnswers(v.answers);
      const restoredStep = Math.min(v.step, questions.length - 1);
      if (quiz) moveToQuestion(restoredStep);
      else setStep(restoredStep);
    },
  });
  useEffect(() => {
    if (action.blocked) setAnswers({});
  }, [action.blocked]);
  useEffect(() => {
    if (focusQuestion && draft.ready && !draft.blocked && !action.blocked && questionLegend.current) {
      questionLegend.current.focus();
      setFocusQuestion(false);
    }
  }, [step, focusQuestion, draft.ready, draft.blocked, action.blocked]);
  return (
    <article className="tool-card" id={"activity-" + activity.id}>
      <h3>{activity.snapshot.title}</h3>
      <p>{activity.snapshot.instructions}</p>
      <p>
        배부 버전 {activity.snapshot.revision}
        {activity.due_at
          ? " · 마감 " + formatOperationsDate(activity.due_at)
          : " · 마감 미지정"}
      </p>
      <button
        className="button button-outline"
        onClick={() => downloadActivity(activity)}
      >
        활동지 인쇄 파일
      </button>
      {previous && (
        <aside>
          <details>
            <summary>이 제출 버전 다시 읽기</summary>
            {questions.map((q) => (
              <div key={q.id}>
                <strong>{q.label}</strong>
                <p className="tool-writing">
                  {typeof previous.answers[q.id] === "number"
                    ? q.options?.[Number(previous.answers[q.id])]
                    : previous.answers[q.id]}
                </p>
              </div>
            ))}
            <button
              className="button button-outline"
              onClick={() => downloadActivity(activity, previous.answers)}
            >
              나의 제출본 인쇄 파일
            </button>
          </details>
          <p>
            나의 {previous.version}번째 제출 ·{" "}
            {
              {
                submitted: "선생님 확인 대기",
                revision_requested: "고쳐쓰기 요청",
                completed: "확인 완료",
              }[previous.status]
            }
          </p>
          {previous.feedback && <p>선생님 피드백: {previous.feedback}</p>}
          {previous.result.total !== undefined && (
            <>
              <p>
                퀴즈 결과 {previous.result.score} / {previous.result.total} ·
                점수는 교사 확인·보상과 별도입니다.
              </p>
              {previous.result.items?.map((x) => (
                <p key={x.id}>
                  {questions.find((q) => q.id === x.id)?.label} ·{" "}
                  {x.correct ? "확인했어요" : "다시 생각해 봐요"} ·{" "}
                  {x.explanation}
                </p>
              ))}
            </>
          )}
        </aside>
      )}
      {!closed && !locked && <WorkshopDraftNotice draft={draft} />}
      {!action.blocked && <ActivitySubmissionRecovery
        recovery={submission} disabled={action.busy || action.blocked}
        confirmation={receiptConfirmation}
        onConfirmed={(item, message) => {
          if (item.baseVersion === baseVersion) setSent(true);
          onReceiptConfirmed(message);
        }}
      />}
      {!closed && !locked && (
        <form
          data-tool-dirty={Object.keys(answers).length > 0}
          onSubmit={async (e) => {
            e.preventDefault();
            if (quiz && step < questions.length - 1) {
              moveToQuestion(step + 1);
              return;
            }
            if (await submission.submit(answers)) {
              await draft.clear().catch(() => {});
              setSent(true);
              setAnswers({});
            }
          }}
        >
          <fieldset
            className="hub-fieldset"
            disabled={
              action.busy || action.blocked || submission.busy || draft.blocked || !draft.ready
            }
          >
            {quiz && (
              <>
                <p role="status" aria-atomic="true">
                  생각 다리 {step + 1} / {questions.length}
                </p>
                <progress
                  aria-label="현재 퀴즈 문항"
                  max={questions.length}
                  value={step + 1}
                />
              </>
            )}
            {questions.map((q, i) => (
              <div key={q.id} hidden={quiz && i !== step}>
                {q.kind === "choice" ? (
                  <fieldset>
                    <legend
                      ref={quiz && i === step ? questionLegend : undefined}
                      tabIndex={quiz && i === step ? -1 : undefined}
                    >
                      {q.label}
                    </legend>
                    {q.options?.map((v, n) => (
                      <label className="tool-choice" key={n}>
                        <input
                          type="radio"
                          name={q.id}
                          required={i === step}
                          checked={answers[q.id] === n}
                          onChange={() => setAnswers({ ...answers, [q.id]: n })}
                        />
                        {v}
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <label className="field">
                    {q.label}
                    <textarea
                      aria-label={q.label}
                      required
                      maxLength={2000}
                      value={String(answers[q.id] ?? "")}
                      onChange={(e) =>
                        setAnswers({ ...answers, [q.id]: e.target.value })
                      }
                    />
                  </label>
                )}
              </div>
            ))}
            <div className="button-row">
              {quiz && step > 0 && (
                <button
                  type="button"
                  className="button button-outline"
                  onClick={() => moveToQuestion(step - 1)}
                >
                  앞 문제
                </button>
              )}
              <button className="button button-primary"
                disabled={submission.waiting && (!quiz || step === questions.length - 1)}>
                {quiz && step < questions.length - 1
                  ? "다음 생각 다리"
                  : submission.canResend
                    ? "답안을 확인하고 다시 제출"
                  : previous?.status === "revision_requested"
                    ? "고친 활동 제출"
                    : "활동 제출"}
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {closed && <p>종료되었거나 마감된 활동입니다.</p>}
      <p role="status">
        {sent ? "제출했어요. 제출한 내용은 해당 버전으로 보존되며 선생님의 확인을 기다립니다." : action.message}
      </p>
    </article>
  );
}
function ReviewAnswer({
  owner,
  state,
  answer,
}: {
  owner: string;
  state: ClassroomToolState;
  answer: ActivityAnswer;
}) {
  const action = useToolAction(owner, state.classroom.id),
    [feedback, setFeedback] = useState(""),
    activity =
      state.activities.find((a) => a.id === answer.activity_id) ??
      (answer.activity_snapshot
        ? {
            id: answer.activity_id,
            snapshot: answer.activity_snapshot,
            active: true,
            due_at: null,
            created_at: "",
          }
        : undefined);
  const draft = useWorkshopDraft({
    owner,
    scope: "feedback",
    context: { classroom: state.classroom.id, answer: answer.id },
    payload: { feedback },
    enabled:
      answer.status === "submitted" &&
      state.classroom.canReview &&
      !state.classroom.archived,
    apply: (p) => setFeedback(typeof p.feedback === "string" ? p.feedback : ""),
  });
  return (
    <article className="tool-card">
      <h4>
        {answer.student_name} · {activity?.snapshot.title ?? "배부 활동"} ·{" "}
        {answer.version}번째 제출
      </h4>
      {Object.entries(answer.answers).map(([id, value]) => (
        <p key={id}>
          <strong>
            {activity?.snapshot.questions.find((q) => q.id === id)?.label ?? id}
          </strong>
          <br />
          {typeof value === "number"
            ? (activity?.snapshot.questions.find((q) => q.id === id)?.options?.[
                value
              ] ?? "선택 " + (value + 1))
            : value}
        </p>
      ))}
      <button
        className="button button-outline"
        onClick={() => activity && downloadActivity(activity, answer.answers)}
        disabled={!activity}
      >
        제출본 인쇄 파일
      </button>
      {answer.status === "submitted" &&
      state.classroom.canReview &&
      !state.classroom.archived ? (
        <form
          data-tool-dirty={draft.unsaved}
          onSubmit={(e) => e.preventDefault()}
        >
          <WorkshopDraftNotice draft={draft} />
          <div className="button-row">
            {feedbackStarters.map((text, i) => (
              <button
                type="button"
                key={i}
                className="button button-outline"
                onClick={() => setFeedback(text)}
              >
                피드백 시작 문구 {i + 1}
              </button>
            ))}
          </div>
          <label className="field">
            {answer.student_name}에게 피드백
            <textarea
              aria-label={answer.student_name + "에게 피드백"}
              disabled={action.busy || action.blocked}
              maxLength={2000}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </label>
          <div className="button-row">
            <button
              disabled={!feedback.trim() || action.busy || action.blocked}
              className="button button-primary"
              onClick={() =>
                void action.run("activity_review", {
                  id: answer.id,
                  status: "completed",
                  feedback,
                })
              }
            >
              활동 확인·보상 반영
            </button>
            <button
              disabled={!feedback.trim() || action.busy || action.blocked}
              className="button button-outline"
              onClick={() =>
                void action.run("activity_review", {
                  id: answer.id,
                  status: "revision_requested",
                  feedback,
                })
              }
            >
              고쳐쓰기 요청
            </button>
          </div>
        </form>
      ) : (
        <p>
          {answer.status === "completed"
            ? "확인 완료"
            : answer.status === "revision_requested"
              ? "고쳐쓰기 요청"
              : "확인 대기"}{" "}
          · {answer.feedback}
        </p>
      )}
      <p role="status">{action.message}</p>
    </article>
  );
}
function PaperConfirmation({
  owner,
  state,
}: {
  owner: string;
  state: ClassroomToolState;
}) {
  const action = useToolAction(owner, state.classroom.id),
    [activity, setActivity] = useState(state.activities[0]?.id ?? ""),
    [student, setStudent] = useState(state.today[0]?.id ?? ""),
    [note, setNote] = useState(""),
    [confirmed, setConfirmed] = useState(false);
  return (
    <details className="tool-card">
      <summary>종이로 제출한 활동 확인 기록</summary>
      <p>
        학생의 온라인 제출본을 대신 만들지 않고 교사가 확인한 사실·피드백만
        별도로 기록합니다. 같은 활동의 온라인 확인과 보상은 중복 지급하지
        않습니다.
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            await action.run("paper_confirm", {
              activity,
              student,
              note,
              confirmed,
            })
          ) {
            setNote("");
            setConfirmed(false);
          }
        }}
      >
        <fieldset
          className="hub-fieldset"
          disabled={action.busy || action.blocked || state.classroom.archived}
        >
          <label className="field">
            종이로 확인할 배부 활동
            <select
              aria-label="종이로 확인할 배부 활동"
              required
              value={activity}
              onChange={(e) => {
                setActivity(e.target.value);
                setConfirmed(false);
              }}
            >
              {state.activities.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.snapshot.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            종이 활동을 제출한 학생
            <select
              aria-label="종이 활동을 제출한 학생"
              required
              value={student}
              onChange={(e) => {
                setStudent(e.target.value);
                setConfirmed(false);
              }}
            >
              {state.today.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            종이 활동 관찰·피드백
            <textarea
              required
              maxLength={2000}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setConfirmed(false);
              }}
            />
          </label>
          <label className="tool-choice">
            <input
              required
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            해당 학생의 종이 활동을 직접 확인했으며 관찰 사실만 기록합니다.
          </label>
          <button
            className="button button-primary"
            disabled={!activity || !student || !confirmed}
          >
            종이 활동 확인 기록 저장
          </button>
        </fieldset>
      </form>
      <p role="status">{action.message}</p>
    </details>
  );
}
export function ClassroomActivities({
  owner,
  state,
  student,
  params = {},
  basePath,
}: {
  owner: string;
  state: ClassroomToolState;
  student: boolean;
  params?: Record<string, string | undefined>;
  basePath?: string;
}) {
  const action = useToolAction(owner, state.classroom.id);
  const router = useRouter();
  const studentList = student && !basePath;
  const summary = state.studentActivityPage;
  const list = studentList ? summary : state.lists?.activities;
  // The answer editor is keyed by version. Retain a confirmed receipt above
  // that boundary so refreshing the latest saved version keeps it visible.
  const [confirmation, setConfirmation] = useState<{ owner: string; activity: string; message: string }>();
  return (
    <section className="panel" id="activities">
      <h2>
        {student ? "우리 반 활동·생각 다리" : "배부한 활동·확인할 제출본"}
      </h2>
      {list && (
        <WorkshopListControls
          classroom={state.classroom.id}
          section="activities"
          prefix="activity"
          label="배부 활동"
          list={list}
          params={params}
          statuses={studentList ? studentWorkshopActivityStatuses : [
            ["active", "진행 중"],
            ["closed", "마감·종료"],
          ]}
        />
      )}
      {!student && state.classroom.canReview && (
        <PaperConfirmation owner={owner} state={state} />
      )}
      {(state.papers ?? []).map((p) => (
        <article className="tool-card" key={p.activity_id + p.student_id}>
          <h3>{p.title} · 종이 활동 확인</h3>
          <p>{student ? "나의 종이 활동" : p.student_name} · 교사 기록</p>
          <p className="tool-writing">{p.note}</p>
        </article>
      ))}
      {studentList ? (summary ? (
        <StudentActivitySummary page={summary} />
      ) : (
        <div className="notice">
          <p role="status">나의 활동 목록을 불러오지 못했어요.</p>
          <button type="button" className="button button-outline" onClick={() => router.refresh()}>
            활동 목록 다시 불러오기
          </button>
        </div>
      )) : <>
      <p>
        배부 활동 목록 · 전체 {state.activityTotal}개. 제출본은 버전으로
        보존합니다. 교사 확인이 완료된 활동만 학급 보상 기준에 따라 한 번
        반영됩니다.
      </p>
      {!state.activities.length && <p>아직 배부된 활동이 없어요.</p>}
      {state.activities.map((a) =>
        student ? (
          <StudentActivity
            archived={state.classroom.archived}
            key={
              a.id +
              ":" +
              (state.answers.find((w) => w.activity_id === a.id)?.version ??
                0) +
              ":" +
              (state.answers.find((w) => w.activity_id === a.id)?.status ?? "")
            }
            owner={owner}
            classroom={state.classroom.id}
            activity={a}
            previous={state.answers.find((w) => w.activity_id === a.id)}
            resumeDraft={basePath === "/classroom/activity/" + a.id && params.resume === "1"}
            receiptConfirmation={confirmation?.owner === owner && confirmation.activity === a.id ? confirmation.message : undefined}
            onReceiptConfirmed={message => {
              setConfirmation({ owner, activity: a.id, message });
              router.refresh();
            }}
          />
        ) : (
          <article className="tool-card" key={a.id}>
            <h3>{a.snapshot.title}</h3>
            <p>
              {a.snapshot.kind === "quiz" ? "교사 확인 퀴즈" : "활동지"} · 배부
              버전 {a.snapshot.revision} · {a.active ? "진행" : "종료"}
            </p>
            <button
              className="button button-outline"
              onClick={() => downloadActivity(a)}
            >
              활동지 인쇄 파일
            </button>
            {state.classroom.owner && a.revision && (
              <ActivitySchedule
                owner={owner}
                classroom={state.classroom.id}
                activity={a}
                archived={state.classroom.archived}
              />
            )}
          </article>
        ),
      )}
      </>}
      {!student && state.lists?.answers && (
        <WorkshopListControls
          classroom={state.classroom.id}
          section="activities"
          prefix="answer"
          basePath={basePath}
          label="제출본"
          list={state.lists.answers}
          params={params}
          students={state.today}
          dates
          statuses={[
            ["submitted", "확인 대기"],
            ["revision_requested", "고쳐쓰기 요청"],
            ["completed", "확인 완료"],
          ]}
        />
      )}
      {!student &&
        state.answers.map((w) => (
          <ReviewAnswer
            key={w.id + ":" + w.status}
            owner={owner}
            state={state}
            answer={w}
          />
        ))}
      <p role="status">{action.message}</p>
    </section>
  );
}

function StudentActivitySummary({ page }: { page: StudentWorkshopActivityPage }) {
  if (!page.items.length) return <p>조건에 맞는 활동이 없어요.</p>;
  return page.items.map((activity) => {
    const statuses = {
      new: activity.closed ? "마감·종료" : "미제출",
      revision_requested: activity.closed ? "고쳐쓰기 기한 종료" : "고쳐쓰기 요청",
      submitted: "선생님 확인 대기",
      completed: "확인 완료",
    };
    const linkLabel = activity.saved_draft ? "쓰던 답안 이어 쓰기"
      : !activity.closed && activity.status === "revision_requested" ? "고쳐 쓰기"
      : activity.status !== "new" ? "내 답안 보기"
      : activity.closed ? "활동 안내 보기" : "활동 시작";
    return (
      <article className="tool-card" key={activity.id}>
        <h3>{activity.title}</h3>
        <p>
          {statuses[activity.status]}
          {activity.saved_draft && " · 보관한 답안 초안"}
          {activity.due_at && <> · 마감 <time dateTime={activity.due_at}>{formatOperationsDate(activity.due_at)}</time></>}
        </p>
        <Link
          prefetch={false}
          className="button button-outline"
          href={"/classroom/activity/" + activity.id + (activity.saved_draft ? "?resume=1" : "")}
          aria-label={linkLabel + " · " + activity.title}
        >
          {linkLabel}
        </Link>
      </article>
    );
  });
}
