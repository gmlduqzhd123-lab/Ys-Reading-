import "server-only";
import { getSupabaseConfig } from "./supabase/config";
import { githubScheduleStatus, probeAvailabilityRecovery, probeGithubDelivery, probeGithubSchedule } from "../../scripts/lib/delivery-monitor.mjs";
export type DeliveryRecovery = {
  phase: "requesting" | "requested" | "uncertain" | "running" | "confirmed" | "failed" | "rejected" | "authorization_unavailable";
  requestedAt: string;
  checkedAt: string | null;
  runId: number | null;
};
export type OperatorPcHealth = {
  status: "current" | "delayed" | "unconfigured" | "unavailable";
  lastReportedAt: string | null;
};
export interface DeliveryHealth {
  configured: boolean;
  healthy: boolean;
  code: string;
  checkedAt: string;
  observedAt: string | null;
  notifiedAt: string | null;
  runId: number | null;
  lastSuccessAt?: string | null;
  refreshCode?: string;
  schedule?: Awaited<ReturnType<typeof probeGithubSchedule>>;
  scheduleStatus?: ReturnType<typeof githubScheduleStatus>;
  scheduleSource?: "operator-pc" | "server-github" | null;
  recovery?: DeliveryRecovery | null;
  operatorPc: OperatorPcHealth;
  source: "operator-pc" | "server-github";
}
export async function deliveryHealth(pendingRun?: number): Promise<DeliveryHealth> {
  const now = Date.now();
  let local: Omit<DeliveryHealth, "operatorPc" | "source"> | null = null;
  try {
    const c = getSupabaseConfig();
    if (c) {
      const r = await fetch(c.url + "/rest/v1/rpc/service_delivery_health", {
        method: "POST",
        headers: { apikey: c.key, "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) local = await r.json();
    }
  } catch {}
  const observed = Date.parse(local?.observedAt ?? "");
  const validReport = !!local?.configured && Number.isFinite(observed) && observed <= now + 60000;
  const freshLocal = validReport && now - observed < 45 * 60000;
  const operatorPc: OperatorPcHealth = {
    status: !local ? "unavailable" : !local.configured ? "unconfigured" : freshLocal ? "current" : "delayed",
    lastReportedAt: validReport ? local?.observedAt ?? null : null,
  };
  // The PC may intentionally be off. Public GitHub metadata supplies a second
  // observer; a missing PC heartbeat alone must not invent a delivery failure.
  // Cache only fixed-repository public metadata, never authenticated user data.
  const readToken = process.env.BOOKFOREST_GITHUB_ACTIONS_READ_TOKEN;
  const githubFetcher = (revalidate: number): typeof fetch =>
    (url, options) =>
      fetch(url, {
        ...options,
        headers: { ...options?.headers, ...(readToken ? { Authorization: `Bearer ${readToken}` } : {}) },
        cache: "force-cache",
        next: { revalidate },
      });
  const scheduleProbe = probeGithubSchedule({ now, fetcher: githubFetcher(300) })
    .then<Pick<DeliveryHealth, "schedule" | "scheduleSource" | "scheduleStatus">>(remote => {
      const pc = freshLocal ? local?.schedule : null;
      const usePc = pc && (!remote || Date.parse(pc.startedAt) > Date.parse(remote.startedAt));
      const schedule = usePc ? pc : remote;
      const scheduleSource = usePc ? "operator-pc" : remote ? "server-github" : null;
      return { schedule, scheduleSource, scheduleStatus: githubScheduleStatus(schedule) };
    });
  const recoveryProbe: Promise<DeliveryRecovery | null> =
    probeAvailabilityRecovery(local?.recovery ?? null, { now, fetcher: githubFetcher(20) });
  if (local && freshLocal && local.code === "OK" && (!pendingRun || (local.runId ?? 0) >= pendingRun))
    return { ...local, operatorPc, source: "operator-pc", ...await scheduleProbe, recovery: await recoveryProbe };

  const revalidate = pendingRun || local?.code === "GITHUB_CHECK_RUNNING" ? 20 : freshLocal ? 60 : 300;
  const [result, schedule, recovery] = await Promise.all([
    probeGithubDelivery({ now, fetcher: githubFetcher(revalidate) }), scheduleProbe, recoveryProbe,
  ]);
  if (
    local && freshLocal && !pendingRun &&
    ["GITHUB_CHECK_DELAYED", "GITHUB_NOTIFY_FAILED"].includes(local.code) &&
    (result.runId === null || result.runId < (local.runId ?? 0))
  )
    return {
      ...local,
      operatorPc,
      recovery,
      source: "operator-pc",
      ...schedule,
      ...(result.runId === null ? { refreshCode: result.code } : {}),
    };
  const knownRun = Math.max(pendingRun ?? 0, freshLocal && local?.code === "GITHUB_CHECK_RUNNING" ? local.runId ?? 0 : 0);
  const previousRun = result.runId !== null && result.runId < knownRun;
  const refreshCode = knownRun && result.runId === null ? result.code : undefined;
  const lastSuccessAt = [result.notifiedAt, local?.lastSuccessAt, local?.notifiedAt]
    .filter((value): value is string => !!value && Number.isFinite(Date.parse(value)) && Date.parse(value) <= now + 60000)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  const code = previousRun || refreshCode ? "GITHUB_CHECK_RUNNING" : result.code;
  return {
    configured: true,
    healthy: code === "OK",
    code,
    checkedAt: new Date().toISOString(),
    observedAt: new Date(now).toISOString(),
    notifiedAt: previousRun ? null : result.notifiedAt,
    lastSuccessAt,
    recovery,
    operatorPc,
    ...schedule,
    ...(refreshCode ? { refreshCode } : {}),
    runId: knownRun ? Math.max(knownRun, result.runId ?? 0) : result.runId,
    source: "server-github",
  };
}
