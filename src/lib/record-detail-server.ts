import "server-only";
import type { Profile } from "./auth";
import type { LearningRecord, RecordLookup } from "./classroom-insights";
import type { Feedback } from "./data";
import type { ReviewState } from "./learning-queues";
import { createClient } from "./supabase/server";

export type RecordTextData = { body: string; question: string };
type RecordDetail = LearningRecord & RecordTextData & {
  student_id: string;
  created_at: string;
  verified: boolean;
};

export async function readVisibleRecord(profile: Profile, input: RecordLookup) {
  if (input.kind === "draft" && profile.role !== "student") return null;
  const client = await createClient();
  let query = client.from("learning_record_index")
    .select("id,kind,classroom_id,student_id,student_name,title,recorded_on,status,version,assignment_id,activity,body,question,created_at,verified")
    .eq("id", input.id).eq("kind", input.kind).eq("classroom_id", input.classroom);
  if (profile.role === "student") query = query.eq("student_id", profile.id);
  const { data, error } = await query.maybeSingle().overrideTypes<RecordDetail, { merge: false }>();
  if (error) throw Error("이 기록을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.");
  return data;
}

export async function loadRecordReview(profile: Profile, record: RecordDetail): Promise<Pick<ReviewState, "kind" | "rows" | "presets"> | null> {
  if (profile.role !== "teacher" || !(record.kind === "writing" && record.status === "submitted" ||
    record.kind === "reading" && record.status === "completed" && !record.verified)) return null;
  const client = await createClient();
  const [scope, classroom, latest] = await Promise.all([
    client.rpc("collaboration_state", { p_classroom: record.classroom_id }),
    client.from("classrooms").select("term_state").eq("id", record.classroom_id).maybeSingle(),
    record.kind === "writing" && record.assignment_id
      ? client.from("submissions").select("id").eq("assignment_id", record.assignment_id)
        .eq("student_id", record.student_id).order("version", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve(null),
  ]);
  if (scope.error?.message.includes("BF_FORBIDDEN")) return null;
  if (scope.error || classroom.error || latest?.error)
    throw Error("이 기록의 검토 권한을 확인하지 못했어요.");
  if (classroom.data?.term_state !== "open" || (latest && latest.data?.id !== record.id) ||
    !scope.data?.classes?.some((item: { id: string; owner: boolean; review: boolean }) =>
      item.id === record.classroom_id && (item.owner || item.review))) return null;
  const presets = await client.from("feedback_presets").select("id,title,body").eq("teacher_id", profile.id)
    .order("created_at", { ascending: false }).order("id").limit(100);
  if (presets.error) throw Error("피드백 문구를 불러오지 못했어요.");
  const kind = record.kind === "reading" ? "reading" : "writing";
  return {
    kind,
    rows: [{
      id: record.id, classroom_id: record.classroom_id, student_id: record.student_id,
      student_name: record.student_name, kind, title: record.title || "제목 없는 기록", version: kind === "reading" ? 0 : record.version,
      created_at: record.created_at, mission_title: kind === "writing" ? record.activity : null,
    }],
    presets: presets.data,
  };
}

export async function loadRecordFeedback(id: string) {
  const client = await createClient();
  const { data, error } = await client.from("feedback").select("id,body,created_at")
    .eq("submission_id", id).order("created_at");
  if (error) throw Error("이 글의 피드백을 읽지 못했어요.");
  return data as Pick<Feedback, "id" | "body" | "created_at">[];
}
