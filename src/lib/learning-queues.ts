export interface TodayTask {
    id: string;
    classroom_id: string;
    mission_snapshot: { title: string };
    due_at: string | null;
    state: string;
    version: number | null;
    receipt?: {
      id: string;
      submittedAt: string;
      status: "submitted" | "revision_requested" | "completed";
      feedbackAt: string | null;
    } | null;
}
export interface TodayMissions {
  asOf: string;
  page: number;
  total: number;
  pageSize?: number;
  pendingClasses: number;
  tasks: TodayTask[];
  nextTask?: TodayTask | null;
  issue?: "unavailable" | "recommendation";
}
export interface TodayState extends TodayMissions {
  recentReceipts?: RecentReceipt[] | null;
}
export type RecentReceipt = {
  id: string;
  version: number;
  created_at: string;
  status: "submitted" | "revision_requested" | "completed";
  assignments: { classroom_id: string; title: string };
};
export type ReviewFilters = {
  student: string;
  mission: string;
  waitDays: number;
  version: "all" | "first" | "revision";
};

export function reviewFilters(params: Record<string, string | undefined>, kind: "writing" | "reading"): ReviewFilters {
  const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
  const waitDays = Number(params.reviewWaitDays);
  const version = params.reviewVersion;
  return {
    student: text(params.reviewStudent, 80),
    mission: kind === "writing" ? text(params.reviewMission, 100) : "",
    waitDays: [3, 7, 14].includes(waitDays) ? waitDays : 0,
    version: kind === "writing" && (version === "first" || version === "revision") ? version : "all",
  };
}

export function reviewBatchDraftContext(classroom: string | null, kind: ReviewState["kind"], page: number, filters: ReviewFilters) {
  const previous = { classroom, kind, page };
  const { student, mission, waitDays, version } = filters;
  if (!student && !mission && !waitDays && version === "all") return { context: previous };
  return {
    context: { ...previous, filters: { student: student.toLowerCase(), mission: mission.toLowerCase(), waitDays, version } },
    previous,
  };
}

export type LearningReadIssue = "access" | "unavailable";

export interface ReviewState {
  asOf: string;
  classroom: string | null;
  kind: "reading" | "writing";
  page: number;
  total: number;
  filters: ReviewFilters;
  issue?: LearningReadIssue;
  totals: { writing: number; reading: number; revision: number };
  rows: {
    id: string;
    classroom_id: string;
    student_id: string;
    student_name: string;
    kind: string;
    title: string;
    version: number;
    created_at: string;
    mission_title: string | null;
  }[];
  presets: { id: string; title: string; body: string }[];
}

export type ReviewDraftTarget =
  | { id: string; state: "pending"; row: ReviewState["rows"][number] }
  | { id: string; state: "processed" | "superseded" | "unavailable" };
