import Link from "next/link";
import { formatOperationsDate } from "@/lib/operations";
const attemptFailures: Record<string, string> = {
  BACKUP_TRANSPORT_UNAVAILABLE: "백업 연결 응답을 받지 못했어요.",
  BACKUP_TRANSPORT_FAILED: "서버가 백업 요청을 여러 번 처리하지 못했어요.",
  BACKUP_PERMISSION_DENIED: "백업 전용 인증의 권한을 확인해 주세요.",
  SNAPSHOT_READ_FAILED: "백업에 필요한 원본 자료를 읽지 못했어요.",
  PRIVACY_CHECKPOINT_READ_FAILED: "현재 동의·삭제 정보를 확인하지 못했어요.",
  BACKUP_RESPONSE_INVALID: "서버의 백업 응답 형식을 확인해 주세요.",
};
export interface BackupState {
  asOf: string;
  copies?:{verified_at:string;backup_digest:string;location_kind:string}[];
  health?: { healthy: boolean; code: string; agentCheckedAt: string | null; agentState: string | null };
  attempts?: {
    id: string;
    started_at: string;
    finished_at: string | null;
    status: string;
    error_code: string | null;
  }[];
  runs: {
    id: string;
    created_at: string;
    verified_at: string;
    file_name: string;
    bytes: number;
    table_count: number;
    row_count: number;
    snapshot_digest: string;
  }[];
}
export function OperatorBackupStatus({ state }: { state: BackupState | null }) {
  const copy=state?.copies?.[0],external=copy&&["removable","network"].includes(copy.location_kind),copyFresh=external&&copy.backup_digest===state?.runs[0]?.snapshot_digest&&Date.parse(state!.asOf)-Date.parse(copy.verified_at)<48*3600000;
  const attempt = state?.attempts?.[0];
  const latest = state?.runs[0],
    stale =
      !latest ||
      !state ||
      Date.parse(state.asOf) - Date.parse(latest.verified_at) > 48 * 3600000;
  return (
    <section className="panel">
      <span className="eyebrow">OPERATOR RECOVERY</span>
      <h2>운영자 전체 자료 백업</h2>
      <p role="status">외부 사본: {copyFresh?`최신 암호화 사본 확인 · ${formatOperationsDate(copy!.verified_at)}`:!copy?"외부 사본 검증 기록이 없어요.":!external?"같은 PC 또는 별도 내부 드라이브의 사본만 확인했어요. 외부 보관은 아직 확인되지 않았습니다.":"새 백업의 외부 사본을 다시 확인해 주세요."}</p>
      <p>
        선택한 운영자 PC에 계정·권한·학습 기록·경제 원장을 암호화해 보관합니다.
        백업 파일을 다시 복호화하고 별도 PostgreSQL 환경에 복원해 내용·관계·접근
        권한을 확인한 기록만 표시해요.
      </p>
      {state?.health?.agentCheckedAt && (
        <p role="status">
          자동 연결 점검 · {formatOperationsDate(state.health.agentCheckedAt)} · {state.health.code === "BACKUP_AUTH_REQUIRED"
            ? "백업 연결 인증이 필요해요. 별도 예약 토큰을 설정했다면 만료일을, MCP 방식을 사용한다면 Codex 연결 인증을 확인해 주세요."
            : state.health.code === "BACKUP_PERMISSION_DENIED" ? "백업 연결은 있으나 프로젝트 권한이 부족해요. 책숲 프로젝트와 Database 읽기·쓰기 및 Project Settings 읽기 권한을 확인해 주세요."
            : state.health.code === "BACKUP_TASK_MISSING" ? "백업 예약 작업이 삭제됐어요. 운영자 PC에서 설치 도구로 백업·감시 작업을 다시 등록해 주세요."
            : state.health.code === "BACKUP_TASK_DISABLED" ? "백업 예약 작업이 꺼져 있어요. Windows 작업 스케줄러에서 다시 켜 주세요."
            : state.health.code === "BACKUP_TASK_MISCONFIGURED" ? "백업 실행 파일 또는 실행 계정이 달라졌어요. 설치 도구로 예약 작업을 복구해 주세요."
            : state.health.code === "BACKUP_TASK_FAILED" ? "백업 예약 작업이 오류로 종료됐어요. 운영자 PC의 최근 실행 결과를 확인해 주세요."
            : state.health.code === "BACKUP_TASK_STALE" ? "백업 예약 작업이 45분 이상 실행되지 않았어요. 예약 시간과 Windows 로그인 상태를 확인해 주세요."
            : state.health.code === "BACKUP_TASK_CHECK_UNAVAILABLE" ? "Windows 예약 작업을 점검하지 못했어요. 운영자 PC의 작업 스케줄러를 확인해 주세요."
            : state.health.code === "BACKUP_WATCHDOG_UNAVAILABLE" ? "독립 감시 작업이 없거나 정상 실행되지 않았어요. 설치 도구로 백업·감시 작업을 함께 복구해 주세요."
            : ["BACKUP_AGENT_MISSING","BACKUP_AGENT_OFFLINE"].includes(state.health.code) ? "백업 PC의 보고 신호가 없거나 2시간 이상 지났어요. 기존 백업 검증 시각과 별도로 PC 전원·로그인·예약 작업을 확인해 주세요."
            : state.health.code === "BACKUP_RETRY_WAIT" ? "백업 전용 연결을 재시도하고 있어요. 운영자 PC의 예약 작업 기록에서 실패 단계와 전송 유형을 확인할 수 있어요."
            : state.health.code === "BACKUP_RECOVERY_PENDING" ? "연결 회복 후 새 백업을 검증하고 있어요."
            : state.health.healthy ? "정상" : "백업 상태를 확인해 주세요."}
        </p>
      )}
      {attempt && (
        <p role="status">
          최근 실행:{" "}
          {attempt.status === "failed"
            ? (attempt.error_code && Object.hasOwn(attemptFailures, attempt.error_code)
                ? attemptFailures[attempt.error_code]
                : "백업 실패 · 운영자 PC에서 원인을 확인해 주세요.")
            : attempt.status === "running"
              ? Date.parse(state!.asOf) -
                  Date.parse(attempt.started_at) >
                30 * 60000
                ? "백업 실행 신호가 오래됐어요."
                : "백업·복원 검사 중"
              : "백업·복원 검사 완료"}{" "}
          · {formatOperationsDate(attempt.started_at)}
        </p>
      )}
      <p>
        운영자 PC에서 매일 19시에 백업하며 로그인·연결 회복 시 누락분을 실행합니다.
        독립 감시 작업은 15분마다 실제 연결·권한과 백업 예약 작업을 점검하며, 백업 작업도 감시 작업의 실행 상태를 확인합니다. 실패하면 15~60분 간격으로 재시도합니다. PC가 켜져 있고 운영자
        Windows 계정이 로그인돼 있어야 합니다. 현재 자동 작업은 책숲 프로젝트 전용 인증을 사용합니다. 복구 키를 별도 암호로 내보내 다른 기기에서 복원할 수 있습니다.
        복구 키 파일과 암호는 서로 다른 안전한 장소에 보관해 주세요.
      </p>
      <p className="notice" role="status">
        {!state
          ? "백업 상태를 읽지 못했어요. 운영자 PC의 백업 도구를 확인해 주세요."
          : !latest
            ? "아직 검증된 전체 백업 기록이 없어요."
            : stale
              ? "최근 검증 후 48시간이 지났어요. 운영자 PC의 백업 작업을 확인해 주세요."
              : `전체 자료 복원 검사 확인 · ${formatOperationsDate(latest.verified_at)}`}
      </p>
      {latest && (
        <p>
          암호화 파일 {(latest.bytes / 1024 / 1024).toFixed(2)}MB · 테이블{" "}
          {latest.table_count}개 · 기록 {latest.row_count}건
        </p>
      )}
      <p>
        Google Drive에 저장한 파일·외부 서비스 관리 설정은 별도입니다. 로그인
        세션은 복원하지 않으며 계정은 다시 로그인해야 해요. 운영 DB를 이
        화면에서 되돌리지 않습니다.
      </p>
      <p>
        <Link href="/guide#operator-backup">전체 백업 범위와 운영 방법 →</Link>
      </p>
      <details>
        <summary>최근 백업 확인 이력</summary>
        {state?.runs.map((r) => (
          <p key={r.id}>
            {formatOperationsDate(r.verified_at)} · {r.file_name} ·{" "}
            {r.table_count}개 테이블·{r.row_count}건
          </p>
        ))}
      </details>
    </section>
  );
}
