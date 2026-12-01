"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { classroomAssignmentReceipt, classroomToolCommand } from "@/app/classroom/actions";
import { formatOperationsDate } from "@/lib/operations";
import { type ActivityTemplate } from "@/lib/classroom-tools";
import {
  assignmentStoragePrefix, readPendingAssignments,
  type ActivityAssignment, type PendingActivityAssignment,
} from "@/lib/workshop-assignment-recovery";

function stores() {
  const result: Storage[] = [];
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try { result.push(window[name]); } catch {}
  }
  return result;
}

function pendingItems(prefix: string, fallback: Map<string, PendingActivityAssignment>) {
  const all = new Map(fallback);
  for (const storage of stores()) {
    try {
      for (const item of readPendingAssignments(storage, prefix)) all.set(item.request, item);
    } catch {}
  }
  return [...all.values()].sort((a, b) => b.savedAt - a.savedAt);
}

export function useWorkshopAssignmentRecovery(owner: string, classroom: string, blocked: boolean) {
  const router = useRouter(), prefix = assignmentStoragePrefix(owner, classroom);
  const [items, setItems] = useState<PendingActivityAssignment[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; id?: string }>();
  const [missing, setMissing] = useState<string>();
  const fallback = useRef(new Map<string, PendingActivityAssignment>());
  const inFlight = useRef(false);

  useEffect(() => {
    const sync = () => setItems(pendingItems(prefix, fallback.current));
    function storageChanged(event: StorageEvent) {
      if (event.key === null || event.key.startsWith(prefix)) sync();
    }
    sync();
    window.addEventListener("storage", storageChanged);
    return () => window.removeEventListener("storage", storageChanged);
  }, [prefix]);

  function refresh() {
    setItems(pendingItems(prefix, fallback.current));
  }

  function forget(request: string) {
    fallback.current.delete(request);
    for (const storage of stores()) {
      try { storage.removeItem(prefix + request); } catch {}
    }
    setMissing(old => old === request ? undefined : old);
    refresh();
  }

  function confirmed(item: PendingActivityAssignment, id: string) {
    forget(item.request);
    setNotice({ text: "이 학급에 배부했어요.", id });
    router.refresh();
  }

  async function run(work: () => Promise<boolean>) {
    if (blocked || inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      return await work();
    } catch {
      setNotice({ text: "연결이 끊겨 배부 결과를 확인하지 못했어요. 같은 요청의 배부 결과를 먼저 확인해 주세요." });
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function send(item: PendingActivityAssignment, durable: boolean) {
    const lost = durable
      ? "배부 응답을 확인하지 못했어요. 아래에서 같은 요청의 배부 결과를 확인해 주세요."
      : "이 기기에 배부 요청을 보관할 수 없어요. 화면을 다시 열면 활동 확인에서 배부 여부를 먼저 확인해 주세요.";
    let result: Awaited<ReturnType<typeof classroomToolCommand>>;
    try {
      result = await classroomToolCommand({ owner, classroom, command: "activity_assign", request: item.request, payload: item.payload });
    } catch {
      setNotice({ text: lost });
      return false;
    }
    const id = z.uuid().safeParse(result.data?.id);
    if (result.ok && id.success) {
      confirmed(item, id.data);
      return true;
    }
    if (result.definitive) {
      forget(item.request);
      setNotice({ text: result.message });
    } else setNotice({ text: lost });
    return false;
  }

  return {
    items, busy, notice, missing,
    begin: (payload: ActivityAssignment) => run(async () => {
      // Reloaded forms and newly opened tabs use the stored request, even if
      // the teacher reopens the template with different deadlines or options.
      if (pendingItems(prefix, fallback.current).some(item => item.payload.template === payload.template)) {
        refresh();
        setNotice({ text: "이 양식으로 보낸 배부 요청이 있어요. 그 결과를 먼저 확인해 주세요." });
        return false;
      }
      const item = { request: crypto.randomUUID(), payload, savedAt: Date.now() };
      const durable = stores().some(storage => {
        try {
          storage.setItem(prefix + item.request, JSON.stringify(item));
          return true;
        } catch { return false; }
      });
      if (!durable) fallback.current.set(item.request, item);
      refresh();
      return send(item, durable);
    }),
    check: (item: PendingActivityAssignment) => run(async () => {
      setMissing(undefined);
      const result = await classroomAssignmentReceipt({ owner, classroom, request: item.request, payload: item.payload });
      if (!result.ok) {
        setNotice({ text: result.message });
        return false;
      }
      if (result.id) {
        confirmed(item, result.id);
        return true;
      }
      setMissing(item.request);
      setNotice({ text: "아직 이 요청으로 배부된 활동이 확인되지 않아요. 필요하면 같은 요청을 다시 보낼 수 있어요." });
      return false;
    }),
    resend: (item: PendingActivityAssignment) => run(async () => {
      setMissing(undefined);
      // Only this explicit button resends. The original request ID and payload
      // let the database return a completed operation without repeating it.
      return send(item, !fallback.current.has(item.request));
    }),
  };
}

export function WorkshopAssignmentRecovery({
  recovery, templates, disabled, archived, onConfirmed,
}: {
  recovery: ReturnType<typeof useWorkshopAssignmentRecovery>;
  templates: ActivityTemplate[];
  disabled: boolean;
  archived: boolean;
  onConfirmed: (template: string) => void;
}) {
  if (!recovery.items.length && !recovery.notice) return null;
  const blocked = disabled || recovery.busy;
  return (
    <section className="notice" aria-label="학급 배부 결과">
      {!!recovery.items.length && <h3>배부 요청 결과 확인</h3>}
      {recovery.items.map(item => (
        <div key={item.request}>
          <p>
            {templates.find(t => t.id === item.payload.template)?.title ?? "활동 양식"} · {item.payload.revision}판
            {" · 요청 "}{formatOperationsDate(new Date(item.savedAt).toISOString())}
            {" · "}{item.payload.dueAt ? "마감 " + formatOperationsDate(item.payload.dueAt) : "기한 없음"}
          </p>
          <div className="button-row">
            <button type="button" className="button button-outline" disabled={blocked}
              onClick={async () => { if (await recovery.check(item)) onConfirmed(item.payload.template); }}>
              배부 결과 확인
            </button>
            {recovery.missing === item.request && <button type="button" className="button button-outline"
              disabled={blocked || archived} onClick={async () => { if (await recovery.resend(item)) onConfirmed(item.payload.template); }}>
              같은 배부 요청 다시 보내기
            </button>}
          </div>
        </div>
      ))}
      {recovery.notice && <p role="status">{recovery.notice.text}</p>}
      {recovery.notice?.id && <Link href={"/classroom/activity/" + recovery.notice.id} prefetch={false}>
        배부한 활동 열기
      </Link>}
    </section>
  );
}
