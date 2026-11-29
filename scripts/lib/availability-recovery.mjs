import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { availabilityWorkflowUrl, deliveryDelayMs, githubScheduleStatus } from "./delivery-monitor.mjs";

const login = "gmlduqzhd123-lab";
const pending = new Set(["requesting", "requested", "uncertain", "running"]);
const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };

export function operatorGitHubCredential() {
  if (process.platform !== "win32") return null;
  const installed = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "cmd", "git.exe");
  try {
    const result = execFileSync(existsSync(installed) ? installed : "git.exe", [
      "-c", "credential.interactive=never", "credential", "fill",
    ], {
      cwd: process.env.SystemRoot ?? "C:\\Windows",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
      input: "protocol=https\nhost=github.com\nusername=" + login + "\n\n",
      encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      timeout: 8000, maxBuffer: 16384,
    });
    const fields = Object.fromEntries(result.split(/\r?\n/).filter(line => line.includes("="))
      .map(line => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    return fields.username === login && /^[A-Za-z0-9_.-]{20,512}$/.test(fields.password ?? "")
      ? fields.password : null;
  } catch {
    return null;
  }
}

export async function recoverDelayedAvailability({
  schedule, delivery, previous, save, getCredential = operatorGitHubCredential,
  fetcher = fetch, dispatchFetcher = fetch, now = Date.now(),
}) {
  const lastAttempt = Date.parse(previous?.requestedAt);
  const recentlyRequested = Number.isFinite(lastAttempt) && lastAttempt <= now + 60000 &&
    now - lastAttempt < deliveryDelayMs;
  const waitingForResult = pending.has(previous?.phase) && Number.isFinite(lastAttempt) &&
    lastAttempt <= now + 60000;
  const delayed = githubScheduleStatus(schedule) === "delayed" &&
    ["GITHUB_CHECK_DELAYED", "GITHUB_NOTIFY_FAILED"].includes(delivery.code);
  if (!waitingForResult && (!delayed || recentlyRequested)) return previous ?? null;
  let runs;
  try {
    const response = await fetcher(availabilityWorkflowUrl + "/runs?branch=main&per_page=20", {
      headers, signal: AbortSignal.timeout(10000), cache: "no-store", redirect: "error",
    });
    if (!response.ok) return previous ?? null;
    const data = await response.json();
    if (!Array.isArray(data.workflow_runs) || !data.workflow_runs.length ||
      !data.workflow_runs.every(run => run.head_branch === "main" && Number.isSafeInteger(run.id) && typeof run.status === "string"))
      return previous ?? null;
    runs = data.workflow_runs;
  } catch {
    return previous ?? null;
  }

  if (waitingForResult) {
    const found = runs.find(run => run.event === "workflow_dispatch" && (
      previous.runId ? run.id === previous.runId :
        run.id > previous.priorRunId && run.actor?.login === login &&
        Date.parse(run.created_at) >= lastAttempt - 5000
    ));
    if (found) {
      const phase = found.status === "completed"
        ? found.conclusion === "success" ? "confirmed" : "failed"
        : "running";
      const observed = { ...previous, runId: found.id, phase, checkedAt: new Date(now).toISOString() };
      save(observed);
      return observed;
    }
  }
  const recentlySucceeded = runs.some(run => {
    const at = Date.parse(run.updated_at ?? run.run_started_at ?? run.created_at);
    return run.status === "completed" && run.conclusion === "success" &&
      at <= now + 60000 && now - at < deliveryDelayMs;
  });
  if (!delayed || recentlyRequested || recentlySucceeded || runs.some(run => run.status !== "completed"))
    return previous ?? null;

  const token = await getCredential();
  const reservation = {
    phase: "requesting", priorRunId: Math.max(...runs.map(run => run.id)), runId: null,
    requestedAt: new Date(now).toISOString(),
  };
  if (!token) {
    const unavailable = { ...reservation, phase: "authorization_unavailable" };
    save(unavailable);
    return unavailable;
  }
  // Reserve the attempt before sending. A lost HTTP reply is reconciled with the
  // run list instead of submitting a second dispatch during the same hour.
  save(reservation);
  let result;
  try {
    const response = await dispatchFetcher(availabilityWorkflowUrl + "/dispatches", {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main" }),
      signal: AbortSignal.timeout(10000), redirect: "error",
    });
    result = { ...reservation, phase: response.ok ? "requested" : response.status < 500 && response.status !== 429 ? "rejected" : "uncertain" };
  } catch {
    result = { ...reservation, phase: "uncertain" };
  }
  save(result);
  return result;
}
