"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { recordDetailHref } from "@/lib/classroom-insights";
import type { Classroom } from "@/lib/data";
import { withClassroom } from "@/lib/hub-navigation";
import type { TodayTask } from "@/lib/learning-queues";
import { formatKoreanDate } from "@/lib/rules";
import {
  fetchSubmissionReceipt, readPendingSubmission, submissionRecoveryKey, type PendingSubmission,
} from "@/lib/submission-recovery";

type Item = { assignment: string; classroom?: string; title: string; marker: PendingSubmission };

export function PendingReceipts({ owner, classroom, classes, tasks, next, from }: {
  owner: string;
  classroom: string;
  classes: Classroom[];
  tasks: TodayTask[];
  next?: TodayTask | null;
  from: string;
}) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<{ message: string; href?: string }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    try {
      const prefix = submissionRecoveryKey(owner, "");
      const visible = new Map((next ? [next, ...tasks] : tasks).map(task => [task.id, task]));
      const permitted = new Map(classes.map(item => [item.id, item.name]));
      const found = Object.keys(sessionStorage).flatMap(key => {
        if (!key.startsWith(prefix)) return [];
        const assignment = z.uuid().safeParse(key.slice(prefix.length));
        const marker = readPendingSubmission(sessionStorage.getItem(key));
        if (!assignment.success || !marker) return [];
        const task = visible.get(assignment.data);
        const scope = task?.classroom_id ?? marker.classroomId;
        if (scope && !permitted.has(scope) || classroom && classroom !== scope) return [];
        const title = task?.mission_snapshot.title || (scope ? permitted.get(scope) + " 글쓰기" : "이전에 시도한 글쓰기");
        return [{ assignment: assignment.data, classroom: scope, title, marker }];
      });
      setItems(found.sort((a, b) => b.marker.savedAt - a.marker.savedAt));
    } catch {
      setItems([]);
    }
  }, [owner, classroom, classes, tasks, next]);

  async function check(item: Item) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(item.assignment);
    setNotice(undefined);
    try {
      const receipt = await fetchSubmissionReceipt(owner, item.assignment, item.marker.requestId, controller.signal);
      if (controller.signal.aborted) return;
      if (!receipt) {
        setNotice({ message: "아직 이 요청의 접수 기록을 찾지 못했어요. 잠시 뒤 다시 확인하거나 미션을 열어 주세요." });
        return;
      }
      try {
        const key = submissionRecoveryKey(owner, item.assignment);
        if (readPendingSubmission(sessionStorage.getItem(key))?.requestId === item.marker.requestId)
          sessionStorage.removeItem(key);
      } catch {}
      setItems(items => items.filter(old => old.assignment !== item.assignment || old.marker.requestId !== item.marker.requestId));
      setNotice({
        message: `${receipt.version}번째 글의 접수를 확인했어요. ${formatKoreanDate(receipt.created_at)}`,
        href: item.classroom
          ? recordDetailHref({ id: receipt.id, kind: "writing", classroom_id: item.classroom }, from)
          : withClassroom("/app/work/" + item.assignment, classroom),
      });
      router.refresh();
    } catch {
      if (!controller.signal.aborted)
        setNotice({ message: "접수 결과를 읽지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요." });
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(undefined);
    }
  }

  if (!items.length && !notice) return null;
  return <section className="panel" aria-label="글쓰기 접수 확인">
    {items.length > 0 && <h2>접수 확인이 필요한 글</h2>}
    {items.map(item => <article className="today-task" key={item.assignment}>
      <p>{item.title}</p>
      <div className="button-row">
        <button type="button" className="button button-primary" disabled={!!busy} onClick={() => void check(item)}>
          {busy === item.assignment ? "접수 확인 중…" : "접수 결과 확인"}
        </button>
        <Link className="text-link" href={withClassroom("/app/work/" + item.assignment, item.classroom ?? classroom)}>
          미션 열기
        </Link>
      </div>
    </article>)}
    {notice && <p role="status">{notice.message}{" "}
      {notice.href && <Link className="text-link" href={notice.href}>확인한 제출 보기</Link>}
    </p>}
  </section>;
}
