import { it, expect, vi, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("../src/lib/supabase/config", () => ({
  getSupabaseConfig: () => ({
    url: "https://project.invalid",
    key: "public-test-key",
  }),
}));
import { deliveryHealth } from "../src/lib/delivery-health";
afterEach(() => {
  vi.unstubAllGlobals();
});
function githubResponse(url: string) {
  if (url.includes("/jobs?"))
    return Response.json({
      jobs: [
        {
          name: "public-service",
          completed_at: new Date().toISOString(),
          steps: [
            "Notify one incident and its recovery",
            "Notify backup incident and recovery",
          ].map((name) => ({ name, conclusion: "success" })),
        },
      ],
    });
  return Response.json({
    workflow_runs: [
      {
        id: 8,
        name: "Bookforest availability",
        head_branch: "main",
        event: "schedule",
        status: "completed",
      },
    ],
  });
}
it("keeps the PC notification failure when GitHub cannot verify a replacement", async () => {
  const fetcher = vi.fn(async (url: string) => url.includes("/rpc/")
    ? Response.json({
        configured: true,
        healthy: false,
        code: "GITHUB_NOTIFY_FAILED",
        observedAt: new Date().toISOString(),
        notifiedAt: null,
        runId: 4,
      })
    : new Response(null, { status: 429 }));
  vi.stubGlobal("fetch", fetcher);
  expect(await deliveryHealth()).toMatchObject({
    source: "operator-pc",
    healthy: false,
    code: "GITHUB_NOTIFY_FAILED",
    refreshCode: "GITHUB_RATE_LIMITED",
  });
  expect(fetcher.mock.calls.some(([url]) => url.includes("event=schedule"))).toBe(true);
});

it("replaces a recent but delayed PC report with the new verified GitHub success", async () => {
  const before = Date.now();
  const newest = new Date(before - 2 * 60000).toISOString();
  const older = new Date(before - 301 * 60000).toISOString();
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("/rpc/")) return Response.json({
      configured: true, healthy: false, code: "GITHUB_CHECK_DELAYED",
      runId: 7, observedAt: new Date(before - 6 * 60000).toISOString(), notifiedAt: older,
    });
    if (url.includes("event=schedule")) return Response.json({
      workflow_runs: [
        { head_branch: "main", event: "schedule", status: "completed", run_started_at: newest },
        { head_branch: "main", event: "schedule", status: "completed", run_started_at: older },
        { head_branch: "main", event: "push", status: "completed", run_started_at: new Date(before).toISOString() },
      ],
    });
    return githubResponse(url);
  });
  vi.stubGlobal("fetch", fetcher);
  const result = await deliveryHealth();
  expect(result).toMatchObject({
    healthy: true, code: "OK", source: "server-github", runId: 8,
    schedule: { startedAt: newest, gapMinutes: 299, elapsedMinutes: 2 },
  });
  expect(Date.parse(result.lastSuccessAt!)).toBeGreaterThan(Date.parse(older));
});
it("independently reads fixed public GitHub metadata when the PC is off", async () => {
  const report = new Date(Date.now() - 46 * 60000).toISOString();
  const fetcher = vi.fn(async (url: string) =>
    url.includes("/rpc/")
      ? Response.json({
          configured: true,
          observedAt: report,
        })
      : githubResponse(url),
  );
  vi.stubGlobal("fetch", fetcher);
  expect(await deliveryHealth()).toMatchObject({
    operatorPc: { status: "delayed", lastReportedAt: report },
    source: "server-github",
    healthy: true,
    code: "OK",
    runId: 8,
  });
  for (const call of fetcher.mock.calls.slice(1))
    expect(call[0]).toMatch(
      /^https:\/\/api.github.com\/repos\/gmlduqzhd123-lab\/Ys-Reading-\//,
    );
});
it("does not report success when both observers are unavailable", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(Error("provider diagnostic")),
  );
  expect(await deliveryHealth()).toMatchObject({
    healthy: false,
    code: "GITHUB_STATUS_UNAVAILABLE",
  });
});

it("warns about an old scheduled start even while notification delivery is healthy, then clears on a new scheduled execution", async () => {
  const now = Date.now();
  const old = new Date(now - 71 * 60000).toISOString();
  const recovered = new Date(now - 60000).toISOString();
  let run: string | null = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/rpc/")) return Response.json({
      configured: true, healthy: true, code: "OK", observedAt: new Date(now).toISOString(), runId: 12,
      schedule: { startedAt: old, gapMinutes: 298, elapsedMinutes: 71 },
    });
    if (!run) return new Response(null, { status: 429 });
    return Response.json({ workflow_runs: [
      { event: "push", status: "completed", head_branch: "main", run_started_at: new Date(now).toISOString() },
      { event: "schedule", status: "completed", head_branch: "main", run_started_at: run },
    ] });
  }));
  expect(await deliveryHealth()).toMatchObject({ healthy: true, scheduleStatus: "delayed", scheduleSource: "operator-pc" });
  run = recovered;
  expect(await deliveryHealth()).toMatchObject({ healthy: true, scheduleStatus: "ok", scheduleSource: "server-github", schedule: { startedAt: recovered } });
});

for (const { github, expected } of [
  { github: "completed", expected: { code: "OK", runId: 8 } },
  { github: "older", expected: { code: "GITHUB_CHECK_RUNNING", runId: 8, notifiedAt: null } },
  { github: "limited", expected: { code: "GITHUB_CHECK_RUNNING", runId: 8, refreshCode: "GITHUB_RATE_LIMITED" } },
]) {
  it(`refreshes a running PC observation with GitHub ${github}`, async () => {
    const lastSuccessAt = new Date(Date.now() - 3600000).toISOString();
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("/rpc/")) return Response.json({
        configured: true, healthy: false, code: "GITHUB_CHECK_RUNNING",
        observedAt: new Date().toISOString(), runId: 8, notifiedAt: null, lastSuccessAt,
      });
      if (github === "older" && !url.includes("/jobs?")) {
        const { workflow_runs } = await githubResponse(url).json();
        return Response.json({ workflow_runs: [{ ...workflow_runs[0], id: 7 }] });
      }
      if (github === "limited") return new Response(null, {
        status: 403, headers: { "x-ratelimit-remaining": "0" },
      });
      return githubResponse(url);
    });
    vi.stubGlobal("fetch", fetcher);
    const observed = await deliveryHealth();
    expect(observed).toMatchObject({ source: "server-github", ...expected });
    expect(Date.parse(observed.lastSuccessAt!)).toBeGreaterThanOrEqual(Date.parse(lastSuccessAt));
  });
}

it("reconciles a legacy PC receipt immediately even when its healthy delivery result is reused", async () => {
  const now = Date.now();
  const requestedAt = new Date(now - 90000).toISOString();
  const pending = { phase: "requested", runId: null, requestedAt, checkedAt: null };
  const run = {
    head_branch: "main", event: "workflow_dispatch", id: 42,
    actor: { login: "gmlduqzhd123-lab" }, status: "completed", conclusion: "success",
    created_at: new Date(now - 88000).toISOString(),
  };
  let candidates: typeof run[] | null = [
    run,
    { ...run, id: 43, actor: { login: "another-teacher" } },
    { ...run, id: 44, created_at: new Date(now - 220000).toISOString() },
  ];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/rpc/")) return Response.json({
      configured: true, healthy: true, code: "OK", observedAt: new Date(now).toISOString(), runId: 42, recovery: pending,
    });
    if (url.includes("event=workflow_dispatch"))
      return candidates ? Response.json({ workflow_runs: candidates }) : new Response(null, { status: 429 });
    return githubResponse(url);
  }));
  expect(await deliveryHealth()).toMatchObject({ source: "operator-pc", recovery: {
    phase: "confirmed", runId: 42, requestedAt, checkedAt: expect.any(String),
  } });
  candidates = [run, { ...run, id: 45 }];
  expect((await deliveryHealth()).recovery).toEqual(pending);
  candidates = null;
  expect((await deliveryHealth()).recovery).toEqual(pending);
});
