import fs from "node:fs";
import { monitorHealthy } from "./lib/incident-notification.mjs";
import { recentServiceRecoveries } from "./lib/service-recovery-notification.mjs";
const site = "https://reading-blush-zeta.vercel.app";
let healthy = false;
let errorId = null;
const recoveries = new Map();
for (let attempt = 1; attempt <= 4; attempt++) {
  const [health, monitor] = await Promise.allSettled([
    read("/api/health?deep=1"),
    read("/api/monitor?recoveries=1"),
  ]);
  if (monitor.status === "fulfilled" && monitor.value.ok) {
    for (const recovery of recentServiceRecoveries(monitor.value.data.monitor))
      recoveries.set(recovery.key, recovery);
  }
  if (health.status === "fulfilled") {
    const d = health.value.data;
    errorId =
      typeof d.errorId === "string" && /^[a-f0-9-]{36}$/i.test(d.errorId)
        ? d.errorId
        : null;
    healthy =
      health.value.ok &&
      d.configured === true &&
      d.status === "ok" &&
      d.checks?.database === true &&
      d.checks?.authentication === true &&
      monitor.status === "fulfilled" &&
      monitor.value.ok &&
      monitorHealthy(monitor.value.data.monitor);
  }
  if (healthy) break;
  if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 10000));
}
async function read(path) {
  const response = await fetch(site + path, {
    signal: AbortSignal.timeout(10000),
    cache: "no-store",
  });
  const data = await response.json();
  if (!data || typeof data !== "object") throw Error("INVALID_PROBE_RESPONSE");
  return { ok: response.ok, data };
}
const result = {
  service: "bookforest",
  healthy,
  errorId: healthy ? null : errorId,
  checkedAt: new Date().toISOString(),
  recoveries: [...recoveries.values()],
};
fs.writeFileSync("availability-result.json", JSON.stringify(result));
console.log(JSON.stringify({ ...result, recoveries: recoveries.size }));
process.exitCode = healthy ? 0 : 1;
