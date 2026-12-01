import { pathToFileURL } from "node:url";
import { notificationClient } from "./lib/github-notification-client.mjs";
import { incidentDecision } from "./lib/incident-notification.mjs";

const marker = "<!-- bookforest-recovery-drill-v1 -->";

export async function notifyRecoveryDrill(outcome, run, api) {
  if (!outcome || ["cancelled", "skipped"].includes(outcome))
    return { drill: "unverified" };
  if (!["success", "failure"].includes(outcome))
    throw Error("DRILL_CONTEXT_REQUIRED");

  const issues = [];
  for (let page = 1; page <= 10; page++) {
    const rows = await api("/issues?state=open&per_page=100&page=" + page);
    issues.push(...rows.filter((i) => !i.pull_request));
    if (rows.length < 100) break;
    if (page === 10) throw Error("ISSUE_SCAN_LIMIT");
  }
  const decision = incidentDecision(outcome === "success", issues, marker);
  if (decision.create)
    await api("/issues", "POST", {
      title: "[책숲 운영 알림] 격리 복구 훈련 확인 필요",
      body:
        marker +
        "\n\n격리 환경에서 이식 가능한 백업·독립 Auth 복구 훈련이 실패했습니다. [검사 실행](" +
        run +
        ")에서 해당 훈련 단계를 확인해 주세요.\n\n운영 자료와 다른 PC에서의 복원은 별도 점검 대상입니다. 학생 자료·키·로그 원문은 이 알림에 포함하지 않습니다.",
    });
  for (const n of decision.close) {
    await api("/issues/" + n + "/comments", "POST", {
      deliveryKey: "drill-recovery|" + issues.find((i) => i.number === n)?.body,
      body:
        "격리 환경에서 이식 가능한 백업과 독립 PostgreSQL·Auth 복구 훈련이 통과했습니다. [검사 실행](" +
        run +
        ")\n\n다른 PC와 별도 운영 클라우드 전환은 별도 확인 대상입니다.",
    });
    await api("/issues/" + n, "PATCH", {
      state: "closed",
      state_reason: "completed",
    });
  }
  return {
    drill: "processed",
    created: decision.create,
    recovered: decision.close.length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = "gmlduqzhd123-lab/Ys-Reading-";
  if (
    process.env.GITHUB_REPOSITORY !== repo ||
    process.env.GITHUB_REF !== "refs/heads/main" ||
    !process.env.GITHUB_TOKEN
  )
    throw Error("DRILL_CONTEXT_REQUIRED");
  const run = "https://github.com/" + repo + "/actions/runs/" + process.env.GITHUB_RUN_ID;
  console.log(JSON.stringify(await notifyRecoveryDrill(
    process.env.DRILL_RESULT,
    run,
    notificationClient({ token: process.env.GITHUB_TOKEN }),
  )));
}
