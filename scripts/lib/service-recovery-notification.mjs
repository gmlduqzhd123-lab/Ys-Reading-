import { marker as liveMarker } from "./incident-notification.mjs";

const week = 7 * 24 * 60 * 60 * 1000;
const prefix = "<!-- bookforest-service-recovery:";
const koreanTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric",
  hour: "2-digit", minute: "2-digit", hour12: false,
});

export function recentServiceRecoveries(monitor, now = Date.now()) {
  const asOf = Date.parse(monitor?.asOf);
  if (!Number.isFinite(asOf) || Math.abs(asOf - now) > 120000) return [];
  const rows = monitor.recentRecoveries ?? monitor.incidents;
  if (!Array.isArray(rows)) return [];
  const seen = new Set();
  const recoveries = [];
  for (const row of rows) {
    if (row?.source !== "supabase-cron" || !/^[A-Z0-9_]{1,60}$/.test(row.code ?? "")) continue;
    const opened = Date.parse(row.opened_at), closed = Date.parse(row.closed_at);
    if (!Number.isFinite(opened) || !Number.isFinite(closed) ||
        opened >= closed || closed < now - week || closed > asOf + 60000) continue;
    const startedAt = new Date(opened).toISOString();
    if (seen.has(startedAt)) continue;
    seen.add(startedAt);
    recoveries.push({
      key: startedAt,
      recoveredAt: new Date(closed).toISOString(),
      code: row.code,
    });
  }
  return recoveries.sort((a, b) => a.key.localeCompare(b.key));
}

function reportedByLiveCheck(issue, recovery) {
  const at = Date.parse(issue.created_at);
  return issue.body?.startsWith(liveMarker) &&
    at >= Date.parse(recovery.key) - 6 * 60000 &&
    at <= Date.parse(recovery.recoveredAt) &&
    (issue.state === "open" || Date.parse(issue.closed_at) >= Date.parse(recovery.key));
}

export async function deliverServiceRecoveries(api, recoveries = [], run, now = Date.now()) {
  if (recoveries.length === 0) return 0;
  const issues = [];
  const since = encodeURIComponent(new Date(now - week).toISOString());
  for (let page = 1; page <= 10; page++) {
    const rows = await api("/issues?state=all&per_page=100&since=" + since + "&page=" + page);
    if (!Array.isArray(rows)) throw Error("ISSUE_SCAN_UNAVAILABLE");
    issues.push(...rows.filter((issue) => !issue.pull_request && issue.user?.type === "Bot"));
    if (rows.length < 100) break;
    if (page === 10) throw Error("ISSUE_SCAN_LIMIT");
  }
  const covered = new Set();
  let delivered = 0;
  for (const recovery of recoveries) {
    const marker = prefix + recovery.key + " -->";
    let issue = issues.find((candidate) => candidate.body?.startsWith(marker));
    if (!issue) {
      const live = issues.find((candidate) =>
        !covered.has(candidate.number) && reportedByLiveCheck(candidate, recovery));
      if (live) {
        covered.add(live.number);
        continue;
      }
      issue = await api("/issues", "POST", {
        deliveryKey: marker,
        title: "[책숲 운영 알림] 서비스 장애·복구 기록",
        body: marker +
          "\n\n@gmlduqzhd123-lab 독립 점검이 서비스 이상과 복구를 확인했습니다." +
          "\n\n- 이상 확인 " + koreanTime.format(new Date(recovery.key)) + " (한국 시간)" +
          "\n- 복구 확인 " + koreanTime.format(new Date(recovery.recoveredAt)) + " (한국 시간)" +
          "\n- 점검 결과 `" + recovery.code + "`" +
          "\n\n[서비스 상태](https://reading-blush-zeta.vercel.app/status) · [확인한 점검 실행](" + run + ")",
      });
    }
    if (!Number.isSafeInteger(issue?.number)) throw Error("ISSUE_CONFIRMATION_REQUIRED");
    if (issue.state === "closed") continue;
    await api("/issues/" + issue.number, "PATCH", { state: "closed", state_reason: "completed" });
    delivered++;
    if (delivered === 5) break;
  }
  return delivered;
}
