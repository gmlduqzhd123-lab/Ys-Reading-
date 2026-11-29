"use client";

import { useEffect, useState } from "react";
import type { RecordKind } from "@/lib/classroom-insights";

export type RecordTextData = { body: string; question: string };
type TextResult = { data: RecordTextData } | { failed: true };

export function RecordTextContent({ data }: { data: RecordTextData }) {
  return <>
    <p className="submission-body">{data.body || "아직 내용이 없어요."}</p>
    {data.question && <p className="submission-body">질문 · {data.question}</p>}
  </>;
}

export function RecordText({ id, classroom, kind, owner, onReady }: {
  id: string;
  classroom: string;
  kind: RecordKind;
  owner: string;
  onReady?: (id: string, ready: boolean) => void;
}) {
  const [result, setResult] = useState<TextResult>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ id, classroom, kind });
    onReady?.(id, false);
    void fetch("/api/record-detail?" + query, {
      cache: "no-store",
      headers: { "x-bookforest-actor": owner },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
    }).then(async response => {
      if (!response.ok) throw Error("RECORD_UNAVAILABLE");
      const data = await response.json() as RecordTextData;
      if (controller.signal.aborted) return;
      setResult({ data });
      onReady?.(id, true);
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ failed: true });
    });
    return () => controller.abort();
  }, [id, classroom, kind, owner, attempt, onReady]);
  if (!result) return <p role="status">기록을 읽고 있어요…</p>;
  if ("failed" in result) return <div className="notice">
    <p role="status">기록을 읽지 못했어요. 연결과 접근 권한을 확인해 주세요.</p>
    <button type="button" className="button button-outline" onClick={() => {
      setResult(undefined);
      setAttempt(value => value + 1);
    }}>본문 다시 읽기</button>
  </div>;
  return <RecordTextContent data={result.data} />;
}
