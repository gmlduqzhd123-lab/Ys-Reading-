import Link from "next/link";
import { notFound } from "next/navigation";
import { ReviewQueue } from "@/components/participation/review-queue";
import { ReadingRecordDates } from "@/components/participation/reading-record-dates";
import { requireProfile } from "@/lib/auth";
import { readingRecordStatus, recordLabels, recordLookupSchema, recordReturnHref, recordStatus } from "@/lib/classroom-insights";
import { withClassroom } from "@/lib/hub-navigation";
import { reviewFilters } from "@/lib/learning-queues";
import { pageDestination } from "@/lib/login-entry";
import { loadRecordFeedback, loadRecordReview, readVisibleRecord } from "@/lib/record-detail-server";
import { formatKoreanDate } from "@/lib/rules";

export const metadata = { title: "학습 기록" };

export default async function RecordPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ classroom?: string; kind?: string; from?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const input = recordLookupSchema.safeParse({ id, classroom: query.classroom, kind: query.kind });
  if (!input.success) notFound();
  const back = recordReturnHref(query.from, input.data.classroom, input.data);
  const profile = await requireProfile({
    next: pageDestination("/records/" + id, { ...input.data, from: back, id: undefined }),
  });
  if (profile.role === "student" && profile.consent_status !== "verified") notFound();
  const record = await readVisibleRecord(profile, input.data);
  if (!record) notFound();
  const [review, feedback] = await Promise.all([
    loadRecordReview(profile, record),
    record.kind === "writing" ? loadRecordFeedback(id) : Promise.resolve([]),
  ]);
  const reading = record.kind === "reading";
  const status = reading ? readingRecordStatus(record.status, record.verified) : recordStatus[record.status];
  const dates = reading ? <ReadingRecordDates readOn={record.recorded_on} createdAt={record.created_at} />
    : <time dateTime={record.created_at}>{formatKoreanDate(record.created_at)}</time>;
  return (
    <div className="insights-page">
      <Link className="back-link" href={back} scroll={!back.includes("&focusRecord=")}>
        {back.startsWith("/hub?tab=today&") ? "오늘 할 일로 돌아가기" : "검색 결과로 돌아가기"}
      </Link>
      {review ? (
        <>
          {reading && <p className="form-help">{status} · {dates}</p>}
          <ReviewQueue owner={profile.id} classes={[]} focused={{ id, body: record.body, question: record.question }}
            state={{
              ...review, asOf: new Date().toISOString(), classroom: record.classroom_id,
              page: 1, total: 1, filters: reviewFilters({}, review.kind),
              totals: { writing: 0, reading: 0, revision: 0 },
            }} />
        </>
      ) : (
        <article className="panel search-record">
          <p>{recordLabels[record.kind]} · {status}{record.kind === "writing" && ` · ${record.version}번째 글`}</p>
          <h1>{record.title || "제목 없는 기록"}</h1>
          <p>{profile.role === "teacher" && record.student_name + " · "}
            {dates}
          </p>
          <p className="submission-body">{record.body || "아직 내용이 없어요."}</p>
          {record.question && <p className="submission-body">질문 · {record.question}</p>}
          {record.kind === "writing" && <section aria-label="이 제출판의 피드백">
            <h2>선생님 피드백</h2>
            {feedback.length ? feedback.map(item => (
              <div key={item.id}>
                <time dateTime={item.created_at}>{formatKoreanDate(item.created_at)}</time>
                <p className="submission-body">{item.body}</p>
              </div>
            )) : <p>이 제출판에 남긴 피드백이 아직 없어요.</p>}
          </section>}
        </article>
      )}
      {profile.role === "student" && record.assignment_id &&
        <Link className="button button-outline" href={withClassroom("/app/work/" + record.assignment_id, record.classroom_id)}>
          미션으로 이동
        </Link>}
    </div>
  );
}
