import { expect, it, vi } from "vitest";
import { searchSchema } from "../src/lib/classroom-insights";
import { loadRecordSearch } from "../src/lib/insights-server";
import { loadReviewQueue } from "../src/lib/learning-queues-server";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../src/lib/auth", () => ({ requireProfile: async () => ({ role: "teacher" }) }));
vi.mock("../src/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

it("returns search and review errors as panel state while retaining the scope and filters", async () => {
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
