import "server-only";
import { z } from "zod";
import { createClient } from "./supabase/server";
import { positivePage, workshopSection } from "./workshop-operations";
import { studentWorkshopActivityStatuses, type ClassroomToolState } from "./classroom-tools";
export type WorkshopContext = Omit<ClassroomToolState,
  "activities" | "answers" | "templates" | "library" | "reports" | "shares">;
export async function loadWorkshopLists(
  c: Awaited<ReturnType<typeof createClient>>,
  state: WorkshopContext,
  params: Record<string, string | undefined>,
  student: boolean,
) {
  const section = workshopSection(params.section),
    all = section === "all";
  const filters = (prefix: string) => ({
    q: (
      params[prefix + "Q"] ??
      (prefix === "book" ? params.q : "") ??
      ""
    ).slice(0, 100),
    status: params[prefix + "Status"] ?? "all",
    student: z.uuid().safeParse(params[prefix + "Student"]).success
      ? params[prefix + "Student"]
      : "",
    from: z.iso.date().safeParse(params[prefix + "From"]).success
      ? params[prefix + "From"]
      : "",
    until: z.iso.date().safeParse(params[prefix + "Until"]).success
      ? params[prefix + "Until"]
      : "",
  });
  const get = async (kind: string, prefix: string) => {
    const r = await c.rpc("classroom_workshop_query", {
      p_classroom: state.classroom.id,
      p_kind: kind,
      p_page: positivePage(params[prefix + "Page"]),
      p_filters: filters(prefix),
    });
    if (r.error)
      throw Error(
        "수업 목록을 불러오지 못했어요. 검색 기간과 학급 권한을 확인해 주세요.",
      );
    return r.data;
  };
  const requests = [
    [
      !student && (all || section === "activities" || section === "settings"),
      "activities",
      "activity",
    ],
    [!student && (all || section === "activities"), "answers", "answer"],
    [
      state.classroom.owner && (all || section === "maker"),
      "templates",
      "template",
    ],
    [all || section === "library", "library", "book"],
    [state.classroom.owner && (all || section === "family"), "shares", "share"],
    [
      state.classroom.owner && (all || section === "family"),
      "reports",
      "report",
    ],
  ] as const;
  const studentActivities = student && (all || section === "today")
    ? Promise.resolve(c.rpc("student_workshop_activities", { p_classroom: state.classroom.id })
      .abortSignal(AbortSignal.timeout(8000)))
      .then(({ data, error }) => error ? null : data as ClassroomToolState["studentActivities"])
      .catch(() => null)
    : undefined;
  const activity = filters("activity");
  const studentActivityPage = student && (all || section === "activities")
    ? Promise.resolve(c.rpc("student_workshop_activity_page", {
        p_classroom: state.classroom.id,
        p_page: positivePage(params.activityPage),
        p_status: studentWorkshopActivityStatuses.some(([status]) => status === activity.status) ? activity.status : "all",
        p_q: activity.q,
      }).abortSignal(AbortSignal.timeout(8000)))
      .then(({ data, error }) => error ? null : data as ClassroomToolState["studentActivityPage"])
      .catch(() => null)
    : undefined;
  const [results, recommendations, activityPage] = await Promise.all([
    Promise.all(requests.map(async ([needed, kind, prefix]) =>
      [kind, needed ? await get(kind, prefix) : null] as const)),
    studentActivities,
    studentActivityPage,
  ]);
  const result = {
    ...state,
    studentActivities: recommendations,
    studentActivityPage: activityPage,
    lists: {},
    activities: [],
    answers: [],
    templates: [],
    library: [],
    shares: [],
    reports: [],
  } as ClassroomToolState;
  for (const [k, data] of results)
    if (data) {
      (result as unknown as Record<string, unknown>)[k] = data.items;
      result.lists![k] = {
        total: data.total,
        page: data.page,
        size: data.size,
      };
      if (k === "activities") result.activityTotal = data.total;
      if (k === "library") result.libraryTotal = data.total;
    }
  return result;
}
