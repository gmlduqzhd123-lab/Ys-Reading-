import { actionableBackupProbeCodes, backupTargets } from "./backup-check.mjs";
import { backupIncidentText, backupMarker } from "./incident-notification.mjs";

const unclassifiedMarker = "<!-- backup-reason-unclassified -->";

function reasonTarget(code) {
  if (backupIncidentText(code).code !== code) return null;
  if (code.startsWith("CLOUD_")) return "server";
  if (code.startsWith("BACKUP_COPY_")) return "copy";
  return "pc";
}

export function backupIncidentState(targets, previousBody = "") {
  // The same marker also identifies issues from the earlier single-reason checker.
  const previous = [...previousBody.matchAll(/<!-- backup-reason:([A-Z_]+) -->/g)]
    .map((match) => match[1])
    .filter(reasonTarget);
  const hadUnclassifiedReason = previousBody.startsWith(backupMarker) &&
    (!previous.length || previousBody.includes(unclassifiedMarker));
  const unclassified = hadUnclassifiedReason &&
    !(targets.pc.status === "verified" && targets.server.status === "verified" &&
      ["verified", "inactive"].includes(targets.copy.status));
  const reasons = backupTargets.flatMap((key) => {
    const target = targets[key];
    if (target.status === "verified") return [];
    if (target.status === "failed" && reasonTarget(target.code) === key)
      return [target.code];
    // An unavailable, pending, or inactive check cannot establish recovery.
    const recorded = previous.filter((code) => reasonTarget(code) === key);
    // A fresh PC diagnostic can alert on its own, but never replace a known reason.
    if (
      key === "pc" &&
      actionableBackupProbeCodes.includes(target.code) &&
      recorded.every((code) => code === "BACKUP_CHECK_UNAVAILABLE" || actionableBackupProbeCodes.includes(code))
    )
      return [target.code];
    return recorded;
  });
  return {
    reasons,
    unclassified,
    changed: unclassified !== hadUnclassifiedReason ||
      reasons.length !== previous.length || reasons.some((code) => !previous.includes(code)),
  };
}

export async function deliverBackupIncident(targets, issues, api, run) {
  const owned = issues.filter((issue) =>
    issue.state === "open" && issue.user?.type === "Bot" && issue.body?.startsWith(backupMarker),
  );
  const details = (state) => [
    ...state.reasons.map((code) => "- " + backupIncidentText(code).text),
    ...(state.unclassified ? ["- 이전 백업 장애의 확인 결과가 아직 없습니다."] : []),
  ].join("\n");
  const links = "[서비스 상태](https://reading-blush-zeta.vercel.app/status) · [점검 실행](" + run + ")";
  const body = (state, mention = "") => [
    backupMarker,
    ...state.reasons.map((code) => backupIncidentText(code).marker),
    ...(state.unclassified ? [unclassifiedMarker] : []),
    "",
    mention + details(state),
    "",
    links,
  ].join("\n");

  if (!owned.length) {
    const state = backupIncidentState(targets);
    if (!state.reasons.length) return { created: false, recovered: 0, incidentOpen: false };
    const created = await api("/issues", "POST", {
      title: "[책숲 운영 알림] 전체 백업 확인 필요",
      body: body(state, "@gmlduqzhd123-lab 백업 점검에서 아래 상태를 확인했습니다.\n\n") +
        "\n\n이 알림에는 백업 파일·학생 정보·인증 정보가 포함되지 않습니다.",
    });
    if (!Number.isSafeInteger(created?.number)) throw Error("ISSUE_CONFIRMATION_REQUIRED");
    return { created: true, recovered: 0, incidentOpen: true };
  }

  let recovered = 0;
  for (const issue of owned) {
    const state = backupIncidentState(targets, issue.body);
    if (!state.changed) continue;
    if (!state.reasons.length && !state.unclassified) {
      await api("/issues/" + issue.number + "/comments", "POST", {
        deliveryKey: "backup-recovered|" + issue.body,
        body: "이 이슈에 기록된 백업 장애의 복원 검증과 정상 상태를 확인했습니다.\n\n" + links,
      });
      await api("/issues/" + issue.number, "PATCH", { state: "closed", state_reason: "completed" });
      recovered++;
      continue;
    }
    await api("/issues/" + issue.number + "/comments", "POST", {
      deliveryKey: "backup-reasons|" + issue.body + "|" + JSON.stringify(state.reasons),
      body: "백업 점검 결과가 바뀌었습니다. 계속 확인할 내용입니다.\n\n" + details(state) + "\n\n" + links,
    });
    await api("/issues/" + issue.number, "PATCH", { body: body(state) });
  }
  return { created: false, recovered, incidentOpen: recovered < owned.length };
}
