export const deliveryDelayMs = 60 * 60000;
export const scheduleDelayMinutes = 60;
export function githubScheduleStatus(schedule) {
  if (!schedule) return "unavailable";
  return schedule.elapsedMinutes >= scheduleDelayMinutes ? "delayed" : "ok";
}

export function githubActionFetcher(token) {
  return (url, options) => fetch(url, {
    ...options,
    headers: { ...options?.headers, ...(token ? { Authorization: "Bearer " + token } : {}) },
  });
}
export const deliveryCodes = [
  "OK",
  "GITHUB_CHECK_DELAYED",
  "GITHUB_NOTIFY_FAILED",
  "GITHUB_STATUS_UNAVAILABLE",
  "GITHUB_RATE_LIMITED",
  "GITHUB_CHECK_RUNNING",
];
export const deliveryLabels = {
  OK: "GitHub 점검과 알림 단계가 정상입니다.",
  GITHUB_CHECK_DELAYED:
    "GitHub 점검·알림 확인이 60분 이상 지연됐습니다. 마지막 실행과 GitHub Actions 상태를 확인해 주세요.",
  GITHUB_NOTIFY_FAILED:
    "점검 실행의 GitHub 알림 단계가 실패했습니다. 다음 실행에서 미전송 알림을 다시 처리합니다.",
  GITHUB_STATUS_UNAVAILABLE:
    "GitHub의 실행·알림 결과를 확인하지 못했습니다. 정상으로 간주하지 않고 다시 점검합니다.",
  GITHUB_RATE_LIMITED:
    "GitHub 조회 요청이 제한됐어요. 마지막으로 확인한 알림 결과를 표시하고 다시 점검합니다.",
  GITHUB_CHECK_RUNNING:
    "GitHub 점검이 진행 중입니다. 알림 단계 완료를 기다립니다.",
};
const repo = "gmlduqzhd123-lab/Ys-Reading-";
const availabilityRuns = "/actions/workflows/availability.yml/runs";
export const availabilityWorkflowUrl = "https://api.github.com/repos/" + repo + "/actions/workflows/availability.yml";
export const availabilityDispatchActor = "gmlduqzhd123-lab";
const pendingRecovery = new Set(["requesting", "requested", "uncertain", "running"]);
const pendingRun = new Set(["queued", "waiting", "pending", "requested", "in_progress"]);

export function isAvailabilityRecoveryPending(recovery, now = Date.now()) {
  const requestedAt = Date.parse(recovery?.requestedAt ?? "");
  return pendingRecovery.has(recovery?.phase) && Number.isFinite(requestedAt) && requestedAt <= now + 60000;
}

export function reconcileAvailabilityRecovery(recovery, runs, now = Date.now()) {
  if (!isAvailabilityRecoveryPending(recovery, now)) return recovery;
  const requestedAt = Date.parse(recovery.requestedAt);
  const matches = runs.filter(run => {
    if (run.head_branch !== "main" || run.event !== "workflow_dispatch" ||
      !Number.isSafeInteger(run.id) || run.id < 1) return false;
    if (recovery.runId) return run.id === recovery.runId;
    // Legacy receipts and lost dispatch replies lack a run ID. A narrow
    // creation window and a unique candidate avoid attributing later runs.
    const createdAt = Date.parse(run.created_at ?? "");
    return run.actor?.login === availabilityDispatchActor &&
      run.id > (recovery.priorRunId ?? 0) &&
      createdAt >= requestedAt - 5000 && createdAt <= Math.min(requestedAt + 120000, now + 60000);
  });
  if (matches.length !== 1) return recovery;
  const run = matches[0];
  const phase = run.status === "completed" && typeof run.conclusion === "string"
    ? run.conclusion === "success" ? "confirmed" : "failed"
    : pendingRun.has(run.status) ? "running" : null;
  return phase ? { ...recovery, runId: run.id, phase, checkedAt: new Date(now).toISOString() } : recovery;
}

async function getGithubData(path, fetcher) {
  const r = await fetcher("https://api.github.com/repos/" + repo + path, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(10000),
    cache: "no-store",
    redirect: "error",
  });
  if (r.status === 429 || (r.status === 403 &&
    (r.headers.get("x-ratelimit-remaining") === "0" || r.headers.has("retry-after"))))
    throw Error("GITHUB_RATE_LIMITED");
  if (!r.ok) throw Error("GITHUB_STATUS_UNAVAILABLE");
  return r.json();
}

export async function probeAvailabilityRecovery(recovery, { fetcher = fetch, now = Date.now() } = {}) {
  if (!isAvailabilityRecoveryPending(recovery, now)) return recovery;
  try {
    const data = await getGithubData(availabilityRuns + "?branch=main&event=workflow_dispatch&per_page=20", fetcher);
    return Array.isArray(data.workflow_runs) ? reconcileAvailabilityRecovery(recovery, data.workflow_runs, now) : recovery;
  } catch {
    return recovery;
  }
}

export async function probeGithubSchedule({ fetcher = fetch, now = Date.now() } = {}) {
  try {
    const list = await getGithubData(availabilityRuns + "?branch=main&event=schedule&per_page=5", fetcher);
    const starts = (list.workflow_runs ?? [])
      .filter(r => r.head_branch === "main" && r.event === "schedule" &&
        ["in_progress", "completed"].includes(r.status))
      .map(r => Date.parse(r.run_started_at ?? r.created_at ?? ""))
      .filter(at => Number.isFinite(at) && at <= now + 60000)
      .sort((a, b) => b - a);
    if (!starts.length) return null;
    const [latest, previous] = starts;
    return {
      startedAt: new Date(latest).toISOString(),
      gapMinutes: previous === undefined ? null : Math.floor((latest - previous) / 60000),
      elapsedMinutes: Math.max(0, Math.floor((now - latest) / 60000)),
    };
  } catch {
    return null;
  }
}

export async function probeGithubDelivery({
  fetcher = fetch,
  now = Date.now(),
} = {}) {
  try {
    const list = await getGithubData(availabilityRuns + "?per_page=5", fetcher);
    const runs = (list.workflow_runs ?? []).filter(
      (r) =>
        r.head_branch === "main" &&
        r.name === "Bookforest availability" &&
        ["push", "schedule", "workflow_dispatch"].includes(r.event),
    );
    const latest = runs[0];
    if (!latest || !Number.isSafeInteger(latest.id) || latest.id < 1)
      throw Error("GITHUB_STATUS_UNAVAILABLE");
    if (["queued", "waiting", "pending", "requested"].includes(latest.status))
      return { code: "GITHUB_CHECK_RUNNING", runId: latest.id, notifiedAt: null };
    const completed =
      latest.status === "in_progress"
        ? latest
        : runs.find((r) => r.status === "completed");
    if (!completed)
      return {
        code: "GITHUB_CHECK_RUNNING",
        runId: latest.id,
        notifiedAt: null,
      };
    const jobs = await getGithubData("/actions/runs/" + completed.id + "/jobs?per_page=100", fetcher);
    const job = jobs.jobs?.find((j) => j.name === "public-service");
    const required = [
      "Notify one incident and its recovery",
      "Notify backup incident and recovery",
    ];
    const extra = job?.steps?.find(
      (s) =>
        s.name ===
        "Check independent notification delivery and retry pending incidents",
    );
    const success =
      job &&
      required.every((name) =>
        job.steps?.some((s) => s.name === name && s.conclusion === "success"),
      ) &&
      (!extra ||
        extra.conclusion === "success" ||
        (completed.status === "in_progress" &&
          ["in_progress", "queued"].includes(extra.status)));
    if (
      completed.status === "in_progress" &&
      !required.every((name) =>
        job?.steps?.some((s) => s.name === name && s.conclusion === "success"),
      )
    )
      return {
        code: "GITHUB_CHECK_RUNNING",
        runId: completed.id,
        notifiedAt: null,
      };
    if (!success)
      return {
        code: "GITHUB_NOTIFY_FAILED",
        runId: completed.id,
        notifiedAt: null,
      };
    const at = Date.parse(
      completed.status === "in_progress"
        ? job.steps
            ?.filter(
              (s) => required.includes(s.name) && s.conclusion === "success",
            )
            .map((s) => s.completed_at)
            .filter(Boolean)
            .sort()
            .at(-1)
        : job.completed_at,
    );
    if (!Number.isFinite(at) || at > now + 60000)
      throw Error("GITHUB_STATUS_UNAVAILABLE");
    return {
      code: now - at > deliveryDelayMs ? "GITHUB_CHECK_DELAYED" : "OK",
      runId: completed.id,
      notifiedAt: new Date(at).toISOString(),
    };
  } catch (error) {
    return {
      code: error?.message === "GITHUB_RATE_LIMITED" ? "GITHUB_RATE_LIMITED" : "GITHUB_STATUS_UNAVAILABLE",
      runId: null,
      notifiedAt: null,
    };
  }
}
