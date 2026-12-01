import { z } from "zod";
import { getSupabaseConfig } from "@/lib/supabase/config";
import { formatOperationsDate } from "@/lib/operations";
import { cloudHealth } from "../../../scripts/lib/cloud-health.mjs";
import { backupIncidentText } from "../../../scripts/lib/incident-notification.mjs";

const instant = z.iso.datetime({ offset: true }).nullable();
const pcState = z.object({
  healthy: z.boolean(),
  code: z.string(),
  verifiedAt: instant,
});
const cloudState = z.object({
  configured: z.boolean(),
  healthy: z.boolean(),
  state: z.enum(["queued", "running", "stored", "failed"]).nullable(),
  storedAt: instant,
  verifiedAt: instant,
  lastVerifiedAt: instant.optional(),
  restoreVerified: z.boolean(),
});

function cloudStatus(cloud: z.infer<typeof cloudState> | null) {
  if (!cloud) return "서버 백업 상태를 확인하지 못했어요.";
  if (!cloud.configured) return "서버 백업 설정을 준비 중이에요.";
  if (cloud.state === "failed") return "가장 최근 서버 백업 작업이 실패했어요.";
  if (!cloud.healthy) return "현재 서버 백업 작업이나 보관 파일의 최신성을 확인해 주세요.";
  if (cloud.state === "queued") return "새 서버 백업 작업이 대기 중이에요.";
  if (cloud.state === "running") return "새 서버 백업을 생성하고 있어요.";
  const { code } = cloudHealth(200, cloud);
  if (code === "OK") return "최신 서버 백업 파일의 복원 검증이 완료됐어요.";
  if (code === "CLOUD_RESTORE_PENDING")
    return "서버 백업 파일이 생성됐어요. 이 파일의 복원 검증을 기다리고 있어요.";
  if (code === "CLOUD_RESTORE_OVERDUE")
    return "서버 백업 파일은 보관됐지만 복원 검증이 지연되고 있어요.";
  return "현재 서버 백업의 보관·복원 상태를 확인해 주세요.";
}

export async function BackupHealthSummary() {
  const config = getSupabaseConfig();
  async function read<S extends z.ZodType>(name: string, schema: S): Promise<z.output<S> | null> {
    if (!config) return null;
    try {
      const response = await fetch(config.url + "/rest/v1/rpc/" + name, {
        method: "POST",
        headers: { apikey: config.key, "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      const parsed = schema.safeParse(await response.json());
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
  const [backup, cloud] = await Promise.all([
    read("service_backup_health", pcState),
    read("service_cloud_backup_health", cloudState),
  ]);
  const lastServerVerification =
    cloud?.lastVerifiedAt ?? (cloud?.restoreVerified ? cloud.verifiedAt : null);
  return (
    <section className="panel">
      <h2>백업·복원 검증 상태</h2>
      <p role="status">
        {!backup
          ? "PC 백업 상태를 확인하지 못했어요."
          : backup.healthy && backup.code === "OK"
            ? "PC 전체 백업과 연결 점검이 정상입니다."
            : backupIncidentText(backup.code).text}
      </p>
      {backup?.verifiedAt && (
        <p>
          마지막 PC 백업 복원 검증 ·{" "}
          <time dateTime={new Date(backup.verifiedAt).toISOString()}>{formatOperationsDate(backup.verifiedAt)}</time>
          {" "}한국 시각
        </p>
      )}
      <p role="status">{cloudStatus(cloud)}</p>
      {lastServerVerification && (
        <p>
          마지막 서버 백업 복원 검증 ·{" "}
          <time dateTime={new Date(lastServerVerification).toISOString()}>
            {formatOperationsDate(lastServerVerification)}
          </time>
          {" "}한국 시각
        </p>
      )}
      <p className="form-help">
        GitHub의 점검 실행 성공과 백업의 정상 여부를 구분합니다. 같은 백업
        장애는 운영 이슈 하나로 관리하며, 검증이 끝나기 전에는 복구 완료로
        표시하지 않습니다.
      </p>
    </section>
  );
}
