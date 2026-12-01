// A delivered, acknowledged backup incident is an operational warning, not an
// execution error of the monitoring workflow. The backup health stays false.
import {
  actionableBackupProbeCodes,
  backupTargets,
  freshBackupReceipt,
  validBackupTargets,
} from "./backup-check.mjs";
import { backupIncidentText } from "./incident-notification.mjs";

export function backupMonitorResult(backup, notification, now = Date.now()) {
  if (
    !freshBackupReceipt(backup, now) ||
    !freshBackupReceipt(notification, now) ||
    typeof backup.healthy !== "boolean" ||
    notification.processed !== true ||
    notification.healthy !== backup.healthy ||
    notification.code !== backup.code
  )
    return { ok: false, state: "monitor-error" };
  if (backup.targets) {
    if (
      !validBackupTargets(backup.targets) ||
      !validBackupTargets(notification.targets) ||
      !backupTargets.every((key) =>
        backup.targets[key].status === notification.targets[key].status &&
        backup.targets[key].code === notification.targets[key].code)
    )
      return { ok: false, state: "monitor-error" };
    const targets = backup.targets;
    const checks = Object.values(targets);
    if (
      checks.some((target) => target.status === "unavailable") ||
      (checks.some((target) => target.status === "failed") && notification.incidentOpen !== true)
    )
      return {
        ok: false,
        state: "monitor-error",
        backupHealthy: false,
        incidentOpen: notification.incidentOpen === true,
        targets,
      };
    if (notification.incidentOpen)
      return { ok: true, state: "incident-open", backupHealthy: false, targets };
    if (checks.some((target) => target.status === "pending"))
      return { ok: true, state: "verification-pending", backupHealthy: false, targets };
    return { ok: true, state: "healthy", targets };
  }

  // Accept receipts from previously published workflow versions.
  const unknown = new Set([
    "BACKUP_CHECK_UNAVAILABLE",
    "CLOUD_BACKUP_CHECK_UNAVAILABLE",
    ...actionableBackupProbeCodes,
  ]);
  if (backup.healthy) return { ok: true, state: "healthy" };
  if (
    notification.incidentOpen === true &&
    !unknown.has(backup.code) &&
    backupIncidentText(backup.code).code === backup.code
  )
    return { ok: true, state: "incident-open", backupHealthy: false };
  return { ok: false, state: "monitor-error", backupHealthy: false };
}
