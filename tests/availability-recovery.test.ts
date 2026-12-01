import { expect, it, vi } from "vitest";
import { recoverDelayedAvailability } from "../scripts/lib/availability-recovery.mjs";
import { availabilityWorkflowUrl } from "../scripts/lib/delivery-monitor.mjs";

const now = Date.parse("2026-11-29T10:00:00Z");
const schedule = { elapsedMinutes: 181 };
const delay = { code: "GITHUB_CHECK_DELAYED" };
const oldRun = {
  id: 100, head_branch: "main", status: "completed", conclusion: "success", event: "schedule",
  updated_at: new Date(now - 90 * 60000).toISOString(),
};
const list = (...runs: unknown[]) => vi.fn(async () => Response.json({ workflow_runs: runs }));

it("requests the owned availability workflow only once before confirming its actual result", async () => {
  const save = vi.fn();
  const dispatch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ phase: "requesting", priorRunId: 100 }));
    expect(url).toBe(availabilityWorkflowUrl + "/dispatches");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ ref: "main", return_run_details: true });
    return new Response(null, { status: 204 });
  });
  const options = {
    schedule, delivery: delay, previous: null, save, now, getCredential: () => "fixture-sign-in",
    fetcher: list(oldRun), dispatchFetcher: dispatch,
  };
  const requested = await recoverDelayedAvailability(options);
  expect(requested).toMatchObject({ phase: "requested", runId: null });
  const recovered = {
    ...oldRun, id: 101, event: "workflow_dispatch", actor: { login: "gmlduqzhd123-lab" },
    created_at: new Date(now + 10000).toISOString(),
  };
  const running = await recoverDelayedAvailability({
    ...options, previous: requested, now: now + 60000,
    fetcher: list({ ...recovered, status: "in_progress", conclusion: null }, oldRun),
  });
  expect(running).toMatchObject({ phase: "running", runId: 101 });
  const confirmed = await recoverDelayedAvailability({
    ...options, previous: running, now: now + 120000, fetcher: list(recovered, oldRun),
  });
  expect(confirmed).toMatchObject({ phase: "confirmed", runId: 101 });
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("stores the exact run ID returned by dispatch and ignores a newer manual run", async () => {
  const options = {
    schedule, delivery: delay, previous: null, save: vi.fn(), now,
    getCredential: () => "fixture-sign-in", fetcher: list(oldRun),
    dispatchFetcher: vi.fn(async () => Response.json({ workflow_run_id: 101 })),
  };
  const requested = await recoverDelayedAvailability(options);
  expect(requested).toMatchObject({ phase: "requested", runId: 101 });
  const run = { ...oldRun, event: "workflow_dispatch", actor: { login: "gmlduqzhd123-lab" },
    created_at: new Date(now + 10000).toISOString() };
  expect(await recoverDelayedAvailability({
    ...options, previous: requested, now: now + 60000,
    fetcher: list({ ...run, id: 102 }, { ...run, id: 101, conclusion: "failure" }, oldRun),
  })).toMatchObject({ phase: "failed", runId: 101 });
  expect(options.dispatchFetcher).toHaveBeenCalledTimes(1);
});

it("skips an active check or a success that arrived between probes", async () => {
  const getCredential = vi.fn(() => "fixture-sign-in");
  const options = { schedule, delivery: delay, previous: null, save: vi.fn(), now, getCredential };
  for (const run of [
    { ...oldRun, id: 101, status: "queued", conclusion: null },
    { ...oldRun, id: 101, updated_at: new Date(now - 1000).toISOString() },
  ]) {
    expect(await recoverDelayedAvailability({ ...options, fetcher: list(run, oldRun) })).toBeNull();
  }
  expect(getCredential).not.toHaveBeenCalled();
});

it("keeps an uncertain request reserved and does not accept an unrelated dispatch as confirmation", async () => {
  const dispatch = vi.fn(async () => { throw Error("reply lost"); });
  const options = {
    schedule, delivery: delay, previous: null, save: vi.fn(), now, getCredential: () => "fixture-sign-in",
    fetcher: list(oldRun), dispatchFetcher: dispatch,
  };
  const uncertain = await recoverDelayedAvailability(options);
  expect(uncertain?.phase).toBe("uncertain");
  const result = await recoverDelayedAvailability({
    ...options, now: now + 15 * 60000, previous: uncertain,
    fetcher: list({ ...oldRun, id: 101, event: "workflow_dispatch",
      actor: { login: "fixture-other" }, created_at: new Date(now + 1).toISOString() }, oldRun),
  });
  expect(result?.phase).toBe("uncertain");
  expect(dispatch).toHaveBeenCalledTimes(1);
});
