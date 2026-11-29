"use client";

import { useEffect, useState } from "react";
import type { DeliveryHealth, DeliveryRecovery } from "@/lib/delivery-health";
import { formatOperationsDate } from "@/lib/operations";
import { deliveryLabels, scheduleDelayMinutes } from "../../../scripts/lib/delivery-monitor.mjs";

const labels: Record<string, string> = {
  ...deliveryLabels,
  DELIVERY_SETUP_PENDING: "운영자 PC의 독립 알림 감시를 준비하고 있어요.",
  DELIVERY_MONITOR_STALE: "독립 알림 감시 신호가 45분 이상 지났어요. 운영자 PC와 감시 작업을 확인해 주세요.",
};
const pollable = new Set([
  "GITHUB_CHECK_RUNNING", "GITHUB_CHECK_DELAYED", "GITHUB_NOTIFY_FAILED",
  "GITHUB_STATUS_UNAVAILABLE", "GITHUB_RATE_LIMITED", "DELIVERY_MONITOR_STALE",
]);
const recoveryLabels: Record<DeliveryRecovery["phase"], string> = {
  requesting: "실행 요청 준비",
  requested: "실행 요청 접수",
  uncertain: "실행 요청 응답 확인 필요",
  running: "GitHub에서 실행 중",
  confirmed: "보완 점검 성공",
  failed: "보완 점검 실패",
  rejected: "실행 요청 거절",
  authorization_unavailable: "운영 PC의 GitHub 인증 확인 필요",
};

function intervalLabel(minutes: number) {
  if (minutes < 60) return `${minutes}분`;
  return `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

export function DeliveryLiveStatus({ initial }: { initial: DeliveryHealth | null }) {
  const [state, setState] = useState(initial);
  const running = state?.code === "GITHUB_CHECK_RUNNING";
  const code = state?.code;
  const runId = state?.runId;
  const [refreshError, setRefreshError] = useState(false);
  const [pausedCheck, setPausedCheck] = useState<string>();
  const checkKey = `${code ?? ""}:${runId ?? ""}`;
  const deliveryPolling = !!code && pollable.has(code) && pausedCheck !== checkKey;
  const schedulePolling = state?.scheduleStatus === "delayed" || state?.scheduleStatus === "unavailable";
  useEffect(() => {
    if (!deliveryPolling && !schedulePolling) return;
    const controller = new AbortController();
    const fast = deliveryPolling && running;
    const delay = fast ? 20000 : 60000;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    async function check() {
      if (document.visibilityState === "visible") {
        attempts++;
        try {
          const url = running && runId ? "/api/delivery-health?pending=" + runId : "/api/delivery-health";
          const response = await fetch(url, {
            cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
          });
          if (!response.ok) throw Error();
          const result = await response.json() as DeliveryHealth;
          if (controller.signal.aborted) return;
          setRefreshError(false);
          setState(previous => {
            const latest = result.lastSuccessAt ?? result.notifiedAt;
            const known = previous?.lastSuccessAt ?? previous?.notifiedAt;
            return {
              ...result,
              lastSuccessAt: known && (!latest || Date.parse(known) > Date.parse(latest)) ? known : latest,
              schedule: result.schedule ?? previous?.schedule,
            };
          });
        } catch {
          if (!controller.signal.aborted) setRefreshError(true);
        }
      }
      if (deliveryPolling && attempts >= (fast ? 15 : 5) && !controller.signal.aborted) {
        setPausedCheck(checkKey);
        return;
      }
      if (!controller.signal.aborted) timer = setTimeout(check, delay);
    }
    timer = setTimeout(check, delay);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [checkKey, deliveryPolling, schedulePolling, running, runId]);
  const lastSuccess = state?.lastSuccessAt ?? state?.notifiedAt;
  const recovery = state?.recovery;
  return <>
    <p role="status">
      {refreshError ? "이번 조회가 지연됐어요. 마지막 성공을 유지하고 다시 확인합니다."
        : state ? (labels[state.code] ?? "알림 점검을 다시 확인해 주세요.") : "알림 전달 상태를 확인하지 못했어요."}
      {state?.refreshCode && !refreshError && " " + (labels[state.refreshCode] ?? "GitHub 상태를 다시 확인하고 있어요.")}
      {code && pollable.has(code) && (pausedCheck === checkKey
        ? " 새로고침하면 다시 확인할 수 있어요."
        : running ? " 약 20초 간격으로 다시 확인합니다." : " 약 1분 간격으로 다시 확인합니다.")}
    </p>
    {state?.observedAt && (
      <p>{state.source === "operator-pc" ? "PC 독립 감시" : "서버의 GitHub 실행 확인"} · {formatOperationsDate(state.observedAt)}</p>
    )}
    <p>마지막으로 확인한 알림 완료 · {lastSuccess ? formatOperationsDate(lastSuccess) : "아직 확인하지 못했어요"}</p>
    {state?.scheduleStatus && (
      <p className={state.scheduleStatus === "delayed" ? "notice" : undefined} role="status">
        {state.scheduleStatus === "delayed"
          ? `GitHub 예약 점검 지연 · ${scheduleDelayMinutes}분 이상 예약 실행이 시작되지 않았어요. 다시 실행되면 경고가 해제됩니다.`
          : state.scheduleStatus === "ok" ? "GitHub 예약 점검 정상" : "GitHub 예약 점검 상태를 확인하는 중이에요."}
        {state.scheduleSource === "operator-pc" && " · PC 감시에서 확인"}
      </p>
    )}
    <p>마지막 예약 실행 시작 · {state?.schedule ? formatOperationsDate(state.schedule.startedAt) + " · " + intervalLabel(state.schedule.elapsedMinutes) + " 경과" : "확인되지 않았어요"}</p>
    {typeof state?.schedule?.gapMinutes === "number" && (
      <p>최근 두 예약 실행의 간격 · {intervalLabel(state.schedule.gapMinutes)} · 설정 20분</p>
    )}
    <div className="notice">
      <p><strong>운영 PC의 최근 보완 점검</strong></p>
      {recovery ? <>
        <p>{recoveryLabels[recovery.phase]} · 요청 {formatOperationsDate(recovery.requestedAt)}</p>
        <p>{recovery.checkedAt ? "결과 확인 " + formatOperationsDate(recovery.checkedAt) : "GitHub 실행 결과 확인 전"}
          {Number.isSafeInteger(recovery.runId) && <>
            {" · "}<a className="text-link"
              href={"https://github.com/gmlduqzhd123-lab/Ys-Reading-/actions/runs/" + recovery.runId}>실행 기록 보기</a>
          </>}
        </p>
      </> : <p>아직 보완 점검 보고를 받지 못했어요.</p>}
    </div>
  </>;
}
