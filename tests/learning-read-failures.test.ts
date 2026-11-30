import { beforeEach, expect, it, vi } from "vitest";
import { searchSchema } from "../src/lib/classroom-insights";
import { loadRecordSearch } from "../src/lib/insights-server";
import { loadReviewQueue, loadStudentToday } from "../src/lib/learning-queues-server";

const { rpc, from, profile } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), profile: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../src/lib/auth", () => ({ requireProfile: profile }));
vi.mock("../src/lib/supabase/server", () => ({ createClient: async () => ({ rpc, from }) }));
beforeEach(() => {
  rpc.mockReset();
  from.mockReset();
  profile.mockReset();
});

it("returns search and review errors as panel state while retaining the scope and filters", async () => {
  profile.mockResolvedValue({ role: "teacher" });
  const classroom = "10000000-0000-4000-8000-000000000001";
  rpc.mockResolvedValueOnce({ data: null, error: { message: "statement timeout" } });
  const filters = searchSchema.parse({ kind: "reading", classroom, dateBasis: "created", review: "pending" });
  expect(await loadRecordSearch(filters)).toEqual({ data: null, issue: "unavailable" });
  expect(rpc).toHaveBeenCalledWith("record_search_filtered", expect.objectContaining({
    p_classroom: classroom, p_date_basis: "created", p_review: "pending",
  }));
  rpc.mockResolvedValueOnce({ data: null, error: { message: "BF_FORBIDDEN" } });
  expect(await loadReviewQueue(classroom, "writing", 2, { reviewMission: "미션 이름" })).toMatchObject({
    classroom, page: 2, issue: "access", filters: { mission: "미션 이름" }, rows: [],
  });
});

it("keeps recent submissions visible when mission loading fails and preserves the error as distinct from an empty list", async () => {
  profile.mockResolvedValue({ role: "student", consent_status: "verified", id: "student" });
  rpc.mockReturnValueOnce({ abortSignal: async () => ({ data: null, error: { message: "statement timeout" } }) });
  const first = { id: "my-own-receipt", version: 1 };
  const chain = {
    select: () => chain, eq: () => chain, order: () => chain, limit: () => chain,
    abortSignal: async () => ({ data: [first], error: null }),
  };
  from.mockReturnValueOnce(chain);
  expect(await loadStudentToday(1)).toMatchObject({
    page: 1, tasks: [], issue: "unavailable", recentReceipts: [first],
  });
});

it("keeps the mission list when only the recent submissions read fails", async () => {
  profile.mockResolvedValue({ role: "student", consent_status: "verified", id: "student" });
  const state = { page: 1, tasks: [{ id: "a" }], total: 1 };
  rpc.mockReturnValueOnce({ abortSignal: async () => ({ data: state, error: null }) });
  from.mockImplementationOnce(() => { throw Error("unreachable"); });
  expect(await loadStudentToday(1)).toEqual({ ...state, recentReceipts: null });
});
