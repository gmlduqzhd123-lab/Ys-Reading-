import fs from "node:fs";
import { notificationClient } from "./lib/github-notification-client.mjs";
import { deliverBackupIncident } from "./lib/backup-incident-notification.mjs";
import { freshBackupReceipt, validBackupTargets } from "./lib/backup-check.mjs";
import { deliverServiceRecoveries } from "./lib/service-recovery-notification.mjs";
import { incidentDecision, marker as serviceMarker } from "./lib/incident-notification.mjs";

const backup = process.argv[2] === "--backup";
const repo = "gmlduqzhd123-lab/Ys-Reading-";
if (process.env.GITHUB_REPOSITORY !== repo || !process.env.GITHUB_TOKEN)
  throw Error("NOTIFICATION_CONTEXT_REQUIRED");
const receipt = JSON.parse(fs.readFileSync(
  backup ? "backup-result.json" : "availability-result.json",
  "utf8",
));
if (typeof receipt.healthy !== "boolean") throw Error("PROBE_RECEIPT_REQUIRED");
if (backup && (!freshBackupReceipt(receipt, Date.now()) || !validBackupTargets(receipt.targets)))
  throw Error("BACKUP_PROBE_RECEIPT_REQUIRED");

const api = notificationClient({ token: process.env.GITHUB_TOKEN });
const issues = [];
for (let page = 1; page <= 10; page++) {
  const chunk = await api("/issues?state=open&per_page=100&page=" + page);
  issues.push(...chunk.filter((i) => !i.pull_request));
  if (chunk.length < 100) break;
  if (page === 10) throw Error("ISSUE_SCAN_LIMIT");
}
const run = "https://github.com/" + repo + "/actions/runs/" + process.env.GITHUB_RUN_ID;

if (backup) {
  const result = await deliverBackupIncident(receipt.targets, issues, api, run);
  fs.writeFileSync(
    "backup-notification-result.json",
    JSON.stringify({
      processed: true,
      healthy: receipt.healthy,
      code: receipt.code,
      targets: receipt.targets,
      incidentOpen: result.incidentOpen,
      checkedAt: new Date().toISOString(),
    }),
  );
  console.log(JSON.stringify({ notification: "processed", ...result }));
} else {
  const decision = incidentDecision(receipt.healthy, issues);
  if (decision.create) {
    const created = await api("/issues", "POST", {
      title: "[책숲 운영 알림] 서비스 연결 확인 필요",
      body:
        serviceMarker +
        "\n\n@gmlduqzhd123-lab 서비스 연결 또는 서버 정기 점검 신호에 문제가 확인되었습니다.\n\n" +
        "[서비스 상태](https://reading-blush-zeta.vercel.app/status) · [독립 점검 실행](" +
        run +
        ")" +
        (typeof receipt.errorId === "string" &&
        /^[a-f0-9-]{36}$/i.test(receipt.errorId)
          ? "\n\n문의용 오류 번호: " + receipt.errorId
          : "") +
        "\n\n학생 정보·글·로그인 정보는 이 알림에 포함하지 않습니다. 정상 확인 시 자동으로 복구 알림을 남기고 닫습니다.",
    });
    if (!Number.isSafeInteger(created?.number))
      throw Error("ISSUE_CONFIRMATION_REQUIRED");
  }
  for (const number of decision.close) {
    await api("/issues/" + number + "/comments", "POST", {
      deliveryKey: "recovered|" + issues.find((i) => i.number === number)?.body,
      body: "서비스와 서버 정기 점검 신호의 회복을 확인했습니다. [점검 실행](" + run + ")",
    });
    await api("/issues/" + number, "PATCH", {
      state: "closed",
      state_reason: "completed",
    });
  }
  const replayed = await deliverServiceRecoveries(api, receipt.recoveries, run);
  console.log(JSON.stringify({
    notification: "processed",
    created: decision.create,
    recovered: decision.close.length,
    replayed,
  }));
}
