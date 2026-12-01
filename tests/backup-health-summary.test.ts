import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackupHealthSummary } from "@/components/recovery/backup-health-summary";
import { CloudBackupStatus } from "@/components/recovery/cloud-backup-status";

const verifiedAt = "2026-12-01T10:05:38.848002+00:00";
const pcHealth = { code: "OK", healthy: true, verifiedAt };
const cloudHealth = {
  configured: true,
  healthy: true,
  state: "stored",
  storedAt: "2026-12-01T10:00:00Z",
  restoreVerified: true,
  verifiedAt,
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://bookforest.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "public-fixture");
  vi.setSystemTime(new Date("2026-12-01T11:00:00Z"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function summary(pc: Response | Error, cloud: Response | Error) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const reply = url.endsWith("/service_backup_health") ? pc : cloud;
    if (reply instanceof Error) throw reply;
    return reply;
  }));
  return renderToStaticMarkup(await BackupHealthSummary());
}

it("keeps cloud health visible after the PC request times out", async () => {
  const html = await summary(new Error("timeout"), Response.json(cloudHealth));
  expect(html).toContain("PC 백업 상태를 확인하지 못했어요.");
  expect(html).toContain("최신 서버 백업 파일의 복원 검증이 완료됐어요.");
  expect(html).toContain("마지막 서버 백업 복원 검증");
});

it("keeps the PC verification timeline when cloud response parsing fails", async () => {
  const html = await summary(Response.json(pcHealth), new Response("not JSON"));
  expect(html).toContain("PC 전체 백업과 연결 점검이 정상입니다.");
  expect(html).toContain("서버 백업 상태를 확인하지 못했어요.");
  expect(html).toContain("마지막 PC 백업 복원 검증");
  expect(html).toMatch(/<time datetime="2026-12-01T10:05:38\.848Z">2026-12-01 19:05:38<\/time>/i);
});

it("reports a failed latest cloud run alongside the preceding verification date", async () => {
  const html = await summary(Response.json(pcHealth), Response.json({
    ...cloudHealth, healthy: false, state: "failed",
  }));
  expect(html).toContain("가장 최근 서버 백업 작업이 실패했어요.");
  expect(html).toContain("마지막 서버 백업 복원 검증");
  expect(html).not.toContain("최신 서버 백업 파일의 복원 검증이 완료됐어요.");
});

it("reports a new archive as waiting for verification with the preceding verified date", async () => {
  const newArchive = {
    ...cloudHealth, restoreVerified: false, verifiedAt: null,
    lastVerifiedAt: "2026-11-30T10:05:00Z",
  };
  const html = await summary(Response.json(pcHealth), Response.json(newArchive));
  expect(html).toContain("이 파일의 복원 검증을 기다리고 있어요.");
  expect(html).toContain("마지막 서버 백업 복원 검증");
  expect(html).toContain("2026-11-30 19:05:00");
  expect(html).not.toContain("최신 서버 백업 파일의 복원 검증이 완료됐어요.");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(newArchive)));
  const operatorHtml = renderToStaticMarkup(await CloudBackupStatus());
  expect(operatorHtml).toContain("마지막 별도 PostgreSQL 복원 검사");
  expect(operatorHtml).toContain("2026-11-30 19:05:00");
});

it("shows the new backup in progress and retains the earlier verification date", async () => {
  const html = await summary(Response.json(pcHealth), Response.json({
    ...cloudHealth, state: "running",
  }));
  expect(html).toContain("새 서버 백업을 생성하고 있어요.");
  expect(html).toContain("마지막 서버 백업 복원 검증");
  expect(html).not.toContain("최신 서버 백업 파일의 복원 검증이 완료됐어요.");
});

it("reports stale cloud data even when the prior archive was verified", async () => {
  const html = await summary(Response.json(pcHealth), Response.json({
    ...cloudHealth, healthy: false, storedAt: "2026-11-28T10:00:00Z",
    verifiedAt: "2026-11-28T10:05:00Z",
  }));
  expect(html).toContain("보관 파일의 최신성을 확인해 주세요.");
  expect(html).toContain("2026-11-28 19:05:00");
  expect(html).not.toContain("최신 서버 백업 파일의 복원 검증이 완료됐어요.");
});
