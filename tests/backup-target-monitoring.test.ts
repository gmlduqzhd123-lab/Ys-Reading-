import { expect, it, vi } from "vitest";
import { backupCheck } from "../scripts/lib/backup-check.mjs";
import { backupMonitorResult } from "../scripts/lib/backup-monitor-result.mjs";
import { deliverBackupIncident } from "../scripts/lib/backup-incident-notification.mjs";
import { backupIncidentText, backupMarker } from "../scripts/lib/incident-notification.mjs";

const now = Date.parse("2026-12-02T02:00:00Z");
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60000).toISOString();
const pc = (details = {}) => ({
  ok: true,
  data: { checkedAt: at(0), code: "OK", healthy: true, verifiedAt: at(30), ...details },
});
const server = (details = {}) => ({
  status: 200,
  data: { configured: true, healthy: true, storedAt: at(30), verifiedAt: at(29), restoreVerified: true, state: "stored", ...details },
});
const owned = (...codes: string[]) => ({
  number: 9,
  state: "open",
  user: { type: "Bot" },
  body: [backupMarker, ...codes.map((code) => backupIncidentText(code).marker)].join("\n"),
});
const run = "https://github.com/gmlduqzhd123-lab/Ys-Reading-/actions/runs/123";

it("keeps an actionable PC failure and its issue when the server probe is unavailable", async () => {
  const result = backupCheck(pc({ code: "BACKUP_TASK_MISSING", healthy: false }), null, now);
  expect(result).toMatchObject({
    code: "BACKUP_TASK_MISSING",
    healthy: false,
    targets: {
      pc: { status: "failed", code: "BACKUP_TASK_MISSING" },
      server: { status: "unavailable", code: "CLOUD_BACKUP_CHECK_UNAVAILABLE" },
    },
  });
  const api = vi.fn();
  const initial = await deliverBackupIncident(result.targets, [owned("BACKUP_TASK_MISSING")], api, run);
  expect(initial).toEqual({ created: false, recovered: 0, incidentOpen: true });
  expect(api).not.toHaveBeenCalled();
  expect(backupMonitorResult(result, { ...result, processed: true, incidentOpen: true }, now)).toMatchObject({
    ok: false,
    state: "monitor-error",
    incidentOpen: true,
    targets: result.targets,
  });
});

it("does not clear a historical server incident while a newer archive awaits its own restore", async () => {
  const result = backupCheck(pc(), server({ restoreVerified: false, verifiedAt: null, lastVerifiedAt: at(100) }), now);
  expect(result).toMatchObject({ healthy: false, code: "CLOUD_RESTORE_PENDING", targets: { server: { status: "pending" } } });
  expect(backupCheck(pc(), server({ state: "running" }), now).targets.server.status).toBe("pending");
  const api = vi.fn();
  expect(await deliverBackupIncident(result.targets, [owned("CLOUD_RESTORE_OVERDUE")], api, run)).toMatchObject({
    incidentOpen: true,
  });
  expect(api).not.toHaveBeenCalled();
  expect(backupMonitorResult(result, { ...result, processed: true, incidentOpen: false }, now)).toMatchObject({
    ok: true, state: "verification-pending", backupHealthy: false,
  });
});

it("updates one incident, removes only the confirmed recovered target, then closes on verified recovery", async () => {
  const api = vi.fn(async (route: string, method: string, request?: { body?: string }) => {
    if (route === "/issues" && method === "POST" && request?.body) return { number: 9 };
    return {};
  });
  const failure = backupCheck(
    pc({ code: "BACKUP_AUTH_REQUIRED", healthy: false }),
    server({ restoreVerified: false, verifiedAt: null, storedAt: at(130) }), now,
  );
  expect(await deliverBackupIncident(failure.targets, [{ ...owned("BACKUP_AUTH_REQUIRED"), user: { type: "User" } }], api, run))
    .toEqual({ created: true, recovered: 0, incidentOpen: true });
  expect(api).toHaveBeenCalledTimes(1);
  const createdBody = api.mock.calls[0][2]?.body;
  expect(createdBody).toContain(backupIncidentText("BACKUP_AUTH_REQUIRED").marker);
  expect(createdBody).toContain(backupIncidentText("CLOUD_RESTORE_OVERDUE").marker);

  api.mockClear();
  const recovering = backupCheck(pc(), server({ restoreVerified: false, verifiedAt: null }), now);
  expect(await deliverBackupIncident(recovering.targets, [{ ...owned(), body: createdBody }], api, run))
    .toEqual({ created: false, recovered: 0, incidentOpen: true });
  expect(api).toHaveBeenCalledTimes(2);
  const updateBody = api.mock.calls[1][2]?.body;
  expect(updateBody).not.toContain(backupIncidentText("BACKUP_AUTH_REQUIRED").marker);
  expect(updateBody).toContain(backupIncidentText("CLOUD_RESTORE_OVERDUE").marker);

  api.mockClear();
  const recovered = backupCheck(pc(), server(), now);
  expect(await deliverBackupIncident(recovered.targets, [{ ...owned(), body: updateBody }], api, run))
    .toEqual({ created: false, recovered: 1, incidentOpen: false });
  expect(api).toHaveBeenLastCalledWith("/issues/9", "PATCH", { state: "closed", state_reason: "completed" });
});

it("requires fresh PC restore evidence and keeps copy and notification receipts independent", async () => {
  const result = backupCheck(
    pc({ verifiedAt: null, copies: { configured: true, healthy: false, checkedAt: at(0), code: "BACKUP_COPY_FAILED" } }),
    server(), now,
  );
  expect(result.targets).toMatchObject({
    pc: { status: "unavailable" },
    server: { status: "verified" },
    copy: { status: "failed", code: "BACKUP_COPY_FAILED" },
  });
  expect(backupMonitorResult(result, {
    ...result,
    processed: true,
    incidentOpen: true,
    targets: { ...result.targets, copy: { status: "verified", code: "OK" } },
  }, now)).toEqual({ ok: false, state: "monitor-error" });
});

it.each(["BACKUP_WATCHDOG_UNAVAILABLE", "BACKUP_TASK_CHECK_UNAVAILABLE"])(
  "alerts once for the standalone %s diagnostic and retains a confirmed PC failure",
  async (code) => {
    const result = backupCheck(pc({ code, healthy: false }), server(), now);
    const api = vi.fn().mockResolvedValue({ number: 9 });
    expect(result.targets.pc).toMatchObject({ status: "unavailable", code });
    expect(await deliverBackupIncident(result.targets, [], api, run))
      .toEqual({ created: true, recovered: 0, incidentOpen: true });
    expect(api).toHaveBeenCalledWith("/issues", "POST", expect.objectContaining({
      body: expect.stringContaining(backupIncidentText(code).marker),
    }));
    api.mockClear();
    for (const reason of [code, "BACKUP_TASK_MISSING"]) {
      expect(await deliverBackupIncident(result.targets, [owned(reason)], api, run))
        .toEqual({ created: false, recovered: 0, incidentOpen: true });
    }
    expect(api).not.toHaveBeenCalled();
    expect(backupMonitorResult(result, { ...result, processed: true, incidentOpen: true }, now))
      .toMatchObject({ ok: false, state: "monitor-error", incidentOpen: true });
  },
);

it("keeps a copy incident open until the configured copy is verified", async () => {
  const api = vi.fn();
  const incident = [owned("BACKUP_COPY_FAILED")];
  const inactive = backupCheck(pc(), server(), now);
  expect(await deliverBackupIncident(inactive.targets, incident, api, run))
    .toMatchObject({ recovered: 0, incidentOpen: true });
  expect(api).not.toHaveBeenCalled();
  const verified = backupCheck(pc({ copies: { configured: true, healthy: true, checkedAt: at(0) } }), server(), now);
  expect(await deliverBackupIncident(verified.targets, incident, api, run))
    .toMatchObject({ recovered: 1, incidentOpen: false });

  const invalid = {
    ...verified,
    targets: { ...verified.targets, server: { status: "verified", code: "BACKUP_AUTH_REQUIRED" } },
  };
  expect(backupMonitorResult(invalid, { ...invalid, processed: true, incidentOpen: false }, now))
    .toEqual({ ok: false, state: "monitor-error" });
});
