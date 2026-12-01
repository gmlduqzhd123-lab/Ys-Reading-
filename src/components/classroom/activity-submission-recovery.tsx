"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { classroomSubmissionReceipt, classroomToolCommand } from "@/app/classroom/actions";
import { formatOperationsDate } from "@/lib/operations";
import {
  readWorkshopSubmission, readWorkshopSubmissions, workshopSubmissionIdentity, workshopSubmissionPrefix,
  type PendingWorkshopSubmission,
} from "@/lib/workshop-submission-recovery";

const changed = "제출 응답을 확인하지 못했어요. 답안을 다시 보내기 전에 이 요청의 접수 결과를 확인해 주세요.";
const changedStorage = "bookforest:workshop-submission";

function stored(prefix: string) {
  try { return readWorkshopSubmissions(sessionStorage, prefix); }
  catch { return []; }
}

export function useActivitySubmissionRecovery(owner: string, classroom: string, activity: string, baseVersion: number, blocked: boolean) {
  const router = useRouter(), prefix = workshopSubmissionPrefix(owner, classroom, activity);
  const [markers, setMarkers] = useState<PendingWorkshopSubmission[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<string>();
  const temporary = useRef<PendingWorkshopSubmission | undefined>(undefined);
  const inFlight = useRef(false);
  const current = markers.find(item => item.baseVersion === baseVersion);
  const canResend = !!current && missing === current.request;

  useEffect(() => {
    if (blocked) {
      temporary.current = undefined;
      setMarkers([]);
      setMissing(undefined);
      setNote("");
      return;
    }
    const refresh = () => {
      const items = stored(prefix);
      if (temporary.current && !items.some(item => item.baseVersion === temporary.current?.baseVersion))
        items.push(temporary.current);
      setMarkers(items.sort((a,b) => b.baseVersion - a.baseVersion));
    };
    refresh();
    window.addEventListener(changedStorage, refresh);
    return () => window.removeEventListener(changedStorage, refresh);
  }, [prefix, blocked]);

  function forget(item: PendingWorkshopSubmission) {
    const key = prefix + item.baseVersion;
    try {
      if (readWorkshopSubmission(sessionStorage.getItem(key))?.request === item.request) sessionStorage.removeItem(key);
    } catch {}
    if (temporary.current?.request === item.request) temporary.current = undefined;
    setMissing(old => old === item.request ? undefined : old);
    window.dispatchEvent(new Event(changedStorage));
  }

  async function run<T>(operation: () => Promise<T>): Promise<T | null> {
    if (blocked || inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setNote("");
    try { return await operation(); }
    catch { setNote(changed); return null; }
    finally { inFlight.current = false; setBusy(false); }
  }

  return {
    markers, note, busy, waiting: !!current && !canResend, canResend,
    submit: (answers: Record<string, string | number>) => run(async () => {
      const held = stored(prefix).find(item => item.baseVersion === baseVersion) ??
        (temporary.current?.baseVersion === baseVersion ? temporary.current : current);
      if (held && held.request !== missing) {
        setNote(changed);
        window.dispatchEvent(new Event(changedStorage));
        return false;
      }
      const item = held ?? { request: crypto.randomUUID(), baseVersion, savedAt: Date.now() };
      let durable = true;
      if (!held) {
        try { sessionStorage.setItem(prefix + item.baseVersion, JSON.stringify(item)); }
        catch { temporary.current = item; durable = false; }
        window.dispatchEvent(new Event(changedStorage));
      } else if (temporary.current?.request === item.request) durable = false;
      setMissing(undefined);
      let response: Awaited<ReturnType<typeof classroomToolCommand>>;
      try {
        response = await classroomToolCommand({
          command: "activity_submit", owner, classroom, request: item.request,
          payload: { id: activity, version: item.baseVersion, answers },
        });
      } catch {
        setNote(durable ? changed : changed + " 이 탭을 닫으면 요청 번호를 보관할 수 없어요.");
        return false;
      }
      const receipt = workshopSubmissionIdentity.safeParse(response.data);
      if (response.ok && receipt.success && receipt.data.version === item.baseVersion + 1) {
        forget(item);
        router.refresh();
        return true;
      }
      if (response.definitive && !held) forget(item);
      setNote(response.definitive ? response.message : durable
        ? changed : changed + " 이 탭을 닫으면 요청 번호를 보관할 수 없어요.");
      return false;
    }),
    check: (item: PendingWorkshopSubmission) => run(async () => {
      setMissing(undefined);
      const result = await classroomSubmissionReceipt({
        owner, classroom, activity, baseVersion: item.baseVersion, request: item.request,
      });
      if (!result.ok) { setNote(result.message); return false; }
      if (!result.receipt) {
        setMissing(item.request);
        setNote(item.baseVersion === baseVersion
          ? "아직 이 요청의 접수를 확인하지 못했어요. 현재 답안을 확인한 뒤 같은 요청으로 다시 제출할 수 있어요."
          : "이전 요청의 접수는 확인하지 못했어요. 화면에 표시된 제출 내역을 확인해 주세요.");
        return false;
      }
      forget(item);
      return `서버에서 ${result.receipt.version}번째 제출을 확인했어요. ${formatOperationsDate(result.receipt.createdAt)}`;
    }),
  };
}

export function ActivitySubmissionRecovery({
  recovery, disabled, confirmation, onConfirmed,
}: {
  recovery: ReturnType<typeof useActivitySubmissionRecovery>;
  disabled: boolean;
  confirmation?: string;
  onConfirmed: (item: PendingWorkshopSubmission, message: string) => void;
}) {
  const message = recovery.note || confirmation;
  if (!recovery.markers.length && !message) return null;
  return <section className="notice" aria-label="활동 제출 확인">
    {recovery.markers.map(item => (
      <div className="button-row" key={item.request}>
        <span>{item.baseVersion + 1}번째 제출 요청</span>
        <button type="button" className="button button-outline" disabled={disabled || recovery.busy}
          onClick={async () => {
            const result = await recovery.check(item);
            if (result) onConfirmed(item, result);
          }}>
          제출 결과 확인
        </button>
      </div>
    ))}
    {message && <p role="status">{message}</p>}
  </section>;
}
