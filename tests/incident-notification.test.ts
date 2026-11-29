import { it, expect } from "vitest";
import {
  incidentDecision,
  marker,
  backupMarker,
  monitorHealthy,
  backupIncidentText,
} from "../scripts/lib/incident-notification.mjs";
import {taskFailureCodes} from "../scripts/lib/backup-task-policy.mjs";
import { deliverServiceRecoveries, recentServiceRecoveries } from "../scripts/lib/service-recovery-notification.mjs";
it('provides separate actionable task/authentication reasons while keeping one owned incident',()=>{
 for(const code of taskFailureCodes)expect(backupIncidentText(code)).toMatchObject({code,text:expect.stringMatching(/예약|작업/)});
 expect(backupIncidentText('BACKUP_AUTH_REQUIRED').text).toContain('재인증');
 const issue={number:9,state:'open',user:{type:'Bot'},body:backupMarker+'\n'+backupIncidentText('BACKUP_TASK_MISSING').marker};
 expect(incidentDecision(false,[issue],backupMarker)).toEqual({create:false,close:[]});
 expect(incidentDecision(true,[issue],backupMarker)).toEqual({create:false,close:[9]});
});
it("deduplicates bot owned notifications and never modifies user issues", () => {
  const issues = [
    { number: 1, state: "open", user: { type: "User" }, body: marker },
    { number: 2, state: "open", user: { type: "Bot" }, body: marker },
  ];
  expect(incidentDecision(false, issues)).toEqual({ create: false, close: [] });
  expect(incidentDecision(true, issues)).toEqual({ create: false, close: [2] });
  expect(incidentDecision(false, []).create).toBe(true);
});
it("keeps service recovery separate from unresolved backup incidents", () => {
  const issues = [
    { number: 1, state: "open", user: { type: "Bot" }, body: marker },
    { number: 2, state: "open", user: { type: "Bot" }, body: backupMarker },
  ];
  expect(incidentDecision(true, issues).close).toEqual([1]);
  expect(incidentDecision(true, issues, backupMarker).close).toEqual([2]);
});
it("requires recent independent server heartbeat before recovery", () => {
  const now = Date.now(),
    monitor = {
      checks: [
        {
          source: "supabase-cron",
          checked_at: new Date(now - 720000).toISOString(),
          healthy: true,
          stale: false,
        },
      ],
    };
  expect(monitorHealthy(monitor, now)).toBe(false);
  monitor.checks[0].checked_at = new Date(now).toISOString();
  expect(monitorHealthy(monitor, now)).toBe(true);
});

it("replays recovered incidents once after a gap, even if closing the issue is interrupted", async () => {
  const now = Date.parse("2026-11-29T06:00:00Z");
  const incident = (hoursAgo: number, source = "supabase-cron") => ({
    source, code: "TIMEOUT",
    opened_at: new Date(now - hoursAgo * 3600000).toISOString(),
    closed_at: new Date(now - hoursAgo * 3600000 + 5 * 60000).toISOString(),
  });
  const oldest = incident(5), missed = incident(2);
  const monitor = {
    asOf: new Date(now).toISOString(),
    incidents: [],
    recentRecoveries: [missed, oldest, missed, incident(193), incident(1, "operator-pc"), {
      ...incident(1), closed_at: null,
    }],
  };
  const recoveries = recentServiceRecoveries(monitor, now);
  expect(recoveries.map(r => r.key)).toEqual([oldest.opened_at, missed.opened_at]);
  expect(recentServiceRecoveries({ ...monitor, asOf: oldest.opened_at }, now)).toEqual([]);
  const issues = [
    { number: 1, state: "closed", user: { type: "Bot" }, body: marker, created_at: oldest.opened_at, closed_at: oldest.closed_at },
    { number: 2, state: "open", user: { type: "User" }, body: marker, created_at: missed.opened_at, closed_at: null },
  ];
  let interrupted = true;
  let posts = 0;
  const api = async (route: string, method = "GET", body?: { body?: string; state?: string }) => {
    if (method === "GET") {
      expect(route).toContain("state=all");
      return issues;
    }
    if (method === "POST") {
      posts++;
      expect(body?.body).toContain(missed.opened_at);
      expect(body?.body).toContain("복구 확인 2026년 11월 29일 13:05 (한국 시간)");
      const issue = { number: 3, state: "open", user: { type: "Bot" }, body: body!.body!,
        created_at: new Date(now).toISOString(), closed_at: null };
      issues.push(issue);
      return issue;
    }
    expect(route).toBe("/issues/3");
    if (interrupted) throw Error("temporary GitHub failure");
    issues[2].state = body!.state!;
  };
  await expect(deliverServiceRecoveries(api, recoveries, "/run/1", now)).rejects.toThrow("temporary GitHub failure");
  interrupted = false;
  expect(await deliverServiceRecoveries(api, recoveries, "/run/2", now)).toBe(1);
  expect(await deliverServiceRecoveries(api, recoveries, "/run/3", now)).toBe(0);
  expect(posts).toBe(1);
  expect(issues[1].state).toBe("open");
});
