import fs from "node:fs";
import path from "node:path";
import { createHmac } from "node:crypto";
import { decryptBackup, encryptBackup, projectRef } from "./operator-vault.mjs";
import { backupTransportError } from "./backup-diagnostics.mjs";
export function readAgent(directory, key) {
  const value = decryptBackup(
    fs.readFileSync(path.join(directory, "backup-agent.bfagent"), "utf8"),
    key,
  );
  if (
    value.projectRef !== projectRef ||
    value.url !== `https://${projectRef}.supabase.co` ||
    !/^[a-f0-9]{64}$/.test(value.secret) ||
    !value.apiKey ||
    !Number.isSafeInteger(value.sequence)
  )
    throw Error("BACKUP_AGENT_INVALID");
  return value;
}
export function writeAgent(directory, key, value) {
  const file = path.join(directory, "backup-agent.bfagent");
  fs.writeFileSync(file + ".tmp", encryptBackup(value, key), { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}
async function sendBackupReport(agent, route, errorCode, payload) {
  const signature = createHmac("sha256", Buffer.from(agent.secret, "hex"))
    .update(payload)
    .digest("hex");
  let response;
  try {
    response = await fetch(agent.url + "/rest/v1/rpc/" + route, {
      method: "POST",
      headers: { apikey: agent.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ p_payload: payload, p_signature: signature }),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
  } catch (cause) {
    throw backupTransportError(errorCode, { cause });
  }
  if (!response.ok) throw backupTransportError(errorCode, { response });
  const reply = await response.json().catch(() => null);
  if (reply?.accepted !== true) throw Error(errorCode);
}
export async function reportAgent(directory, key, agent, state, code, phase) {
  // Persist before sending: crashes cannot reuse a sequence with different contents.
  agent.sequence++;
  writeAgent(directory, key, agent);
  const payload = JSON.stringify({
    version: 1,
    agent: agent.id,
    sequence: agent.sequence,
    checkedAt: new Date().toISOString(),
    state,
    code,
    phase,
  });
  await sendBackupReport(agent, "backup_agent_report", "BACKUP_REPORT_UNAVAILABLE", payload);
}
export async function reportCopies(directory, key, agent, targets) {
  agent.sequence++;
  writeAgent(directory, key, agent);
  const payload = JSON.stringify({
    version: 2,
    agent: agent.id,
    sequence: agent.sequence,
    checkedAt: new Date().toISOString(),
    targets,
  });
  await sendBackupReport(agent, "backup_copy_report", "COPY_REPORT_UNAVAILABLE", payload);
}
export async function reportDelivery(directory, key, agent, result) {
  agent.sequence++;
  writeAgent(directory, key, agent);
  const observation = {
    version: 3,
    agent: agent.id,
    sequence: agent.sequence,
    checkedAt: new Date().toISOString(),
    runId: result.runId,
    notifiedAt: result.notifiedAt,
    code: result.code === "GITHUB_RATE_LIMITED" ? "GITHUB_STATUS_UNAVAILABLE" : result.code,
  };
  const recovery = result.recovery && {
    phase: result.recovery.phase,
    requestedAt: result.recovery.requestedAt,
    checkedAt: result.recovery.checkedAt ?? null,
    runId: result.recovery.runId ?? null,
  };
  const send = async (schedule, recoveryState) => {
    const payload = JSON.stringify({
      ...observation,
      ...(schedule ? { schedule: { startedAt: schedule.startedAt, gapMinutes: schedule.gapMinutes } } : {}),
      ...(recoveryState ? { recovery: recoveryState } : {}),
    });
    const signature = createHmac("sha256", Buffer.from(agent.secret, "hex")).update(payload).digest("hex");
    const response = await fetch(agent.url + "/rest/v1/rpc/delivery_agent_report", {
      method: "POST",
      headers: { apikey: agent.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ p_payload: payload, p_signature: signature }),
      signal: AbortSignal.timeout(12000),
    });
    const reply = await response.json().catch(() => null);
    return { accepted: response.ok && reply?.accepted === true, rejectedFormat: response.status === 400 && reply?.message === "BF_INVALID_INPUT" };
  };
  let report = await send(result.schedule, recovery);
  if (!report.accepted && report.rejectedFormat && recovery)
    report = await send(result.schedule, null);
  if (!report.accepted && report.rejectedFormat && result.schedule)
    report = await send(null, null);
  if (!report.accepted) throw Error("DELIVERY_REPORT_UNAVAILABLE");
}
