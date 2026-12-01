import { taskFailureCodes } from "./backup-task-policy.mjs";
import { cloudHealth } from "./cloud-health.mjs";
import { copyWarning } from "./copy-report.mjs";

export const backupTargets = ["pc", "server", "copy"];
const pcCodes = new Set([
  ...taskFailureCodes,
  "BACKUP_MISSING",
  "BACKUP_STALE",
  "BACKUP_AUTH_REQUIRED",
  "BACKUP_PERMISSION_DENIED",
  "BACKUP_FAILED",
  "BACKUP_STALLED",
  "BACKUP_RETRY_WAIT",
  "BACKUP_AGENT_MISSING",
  "BACKUP_AGENT_OFFLINE",
]);
export const actionableBackupProbeCodes = [
  "BACKUP_TASK_CHECK_UNAVAILABLE",
  "BACKUP_WATCHDOG_UNAVAILABLE",
];
const backupTargetCodes = {
  pc: {
    verified: ["OK"],
    pending: ["BACKUP_RECOVERY_PENDING"],
    failed: [...pcCodes].filter((code) => !actionableBackupProbeCodes.includes(code)),
    unavailable: ["BACKUP_CHECK_UNAVAILABLE", ...actionableBackupProbeCodes],
  },
  server: {
    verified: ["OK"],
    pending: ["CLOUD_RESTORE_PENDING"],
    failed: ["CLOUD_BACKUP_STALE", "CLOUD_RESTORE_OVERDUE"],
    unavailable: ["CLOUD_BACKUP_CHECK_UNAVAILABLE"],
  },
  copy: {
    verified: ["OK"],
    inactive: ["OK"],
    failed: ["BACKUP_COPY_FAILED", "BACKUP_COPY_STALE"],
    unavailable: ["BACKUP_CHECK_UNAVAILABLE"],
  },
};

export function freshBackupReceipt(receipt, now) {
  const at = Date.parse(receipt?.checkedAt);
  return Number.isFinite(at) && Math.abs(now - at) < 120000;
}

function pcBackup(probe, now) {
  const data = probe?.data;
  if (!probe?.ok || !freshBackupReceipt(data, now))
    return { status: "unavailable", code: "BACKUP_CHECK_UNAVAILABLE" };
  const verifiedAt = Date.parse(data.verifiedAt);
  if (
    data.healthy === true &&
    data.code === "OK" &&
    Number.isFinite(verifiedAt) &&
    verifiedAt <= now + 60000 &&
    now - verifiedAt < 48 * 3600000
  )
    return { status: "verified", code: "OK" };
  if (data.code === "BACKUP_RECOVERY_PENDING")
    return { status: "pending", code: data.code };
  if (pcCodes.has(data.code))
    return {
      status: actionableBackupProbeCodes.includes(data.code) ? "unavailable" : "failed",
      code: data.code,
      warning: data.backupHealthy === true &&
        ["BACKUP_AGENT_MISSING", "BACKUP_AGENT_OFFLINE"].includes(data.code),
    };
  return { status: "unavailable", code: "BACKUP_CHECK_UNAVAILABLE" };
}

function serverBackup(probe, now) {
  const result = cloudHealth(probe?.status, probe?.data, now);
  if (result.code === "CLOUD_BACKUP_CHECK_UNAVAILABLE")
    return { status: "unavailable", code: result.code };
  if (probe.data.state === "failed")
    return { status: "failed", code: "CLOUD_BACKUP_STALE" };
  if (!result.healthy)
    return { status: "failed", code: result.code, warning: result.warning };
  // A verified older archive does not verify a newer archive still being prepared.
  if (
    result.code === "CLOUD_RESTORE_PENDING" ||
    ["queued", "running"].includes(probe.data.state)
  )
    return { status: "pending", code: "CLOUD_RESTORE_PENDING" };
  return { status: "verified", code: "OK" };
}

function backupCopy(probe, now) {
  if (!probe?.ok || !freshBackupReceipt(probe.data, now))
    return { status: "unavailable", code: "BACKUP_CHECK_UNAVAILABLE" };
  if (!probe.data.copies?.configured)
    return { status: "inactive", code: "OK" };
  const copy = copyWarning({ healthy: true }, probe.data.copies, now);
  return copy.healthy
    ? { status: "verified", code: "OK" }
    : { status: "failed", code: copy.code, warning: true };
}

export function backupCheck(pc, server, now = Date.now()) {
  const targets = {
    pc: pcBackup(pc, now),
    server: serverBackup(server, now),
    copy: backupCopy(pc, now),
  };
  const results = Object.values(targets);
  const failed = results.filter((target) => target.status === "failed");
  const unavailable = results.find((target) => target.status === "unavailable");
  const pending = results.find((target) => target.status === "pending");
  return {
    healthy: !failed.length && !unavailable && !pending,
    warning: !unavailable && (failed.length > 0
      ? failed.every((target) => target.warning)
      : !!pending),
    code: failed[0]?.code ?? unavailable?.code ?? pending?.code ?? "OK",
    targets,
    checkedAt: new Date(now).toISOString(),
  };
}

export function validBackupTargets(targets) {
  return backupTargets.every((key) => {
    const target = targets?.[key];
    const codesByStatus = backupTargetCodes[key];
    return !!target && Object.hasOwn(codesByStatus, target.status) &&
      codesByStatus[target.status].includes(target.code);
  });
}
