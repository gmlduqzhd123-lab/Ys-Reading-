"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { formatKoreanDate } from "@/lib/rules";
import {
  forgetReviewRequest, isReviewReceiptStorageKey, readReviewRequests, reviewReceiptEvent, reviewReceiptResponse,
} from "@/lib/teacher-review-receipts";

export function ReviewReceipts({ owner, writing, reading, disabled, onConfirmed }: {
  owner: string;
  writing?: number;
  reading?: number;
  disabled: boolean;
  onConfirmed: () => void;
}) {
  const router = useRouter();
  const [items, setItems] = useState<ReturnType<typeof readReviewRequests>>([]);
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const refresh = () => setItems(readReviewRequests(owner));
    const storage = (event: StorageEvent) => {
      if (isReviewReceiptStorageKey(owner, event.key)) refresh();
    };
    refresh();
    window.addEventListener(reviewReceiptEvent, refresh);
    window.addEventListener("storage", storage);
    return () => {
      controller.current?.abort();
      window.removeEventListener(reviewReceiptEvent, refresh);
      window.removeEventListener("storage", storage);
    };
  }, [owner]);

  async function check(requestId: string) {
    if (controller.current || disabled) return;
    const current = new AbortController();
    controller.current = current;
    setBusy(requestId);
    setNotice("");
    try {
      const query = new URLSearchParams({ request: requestId });
      const response = await fetch("/api/review-receipt?" + query, {
        cache: "no-store", headers: { "x-bookforest-actor": owner },
        signal: AbortSignal.any([current.signal, AbortSignal.timeout(12000)]),
      });
      if (!response.ok) throw Error();
      const { receipt } = reviewReceiptResponse.parse(await response.json());
      if (current.signal.aborted) return;
      if (!receipt) {
        setNotice("아직 이 요청의 저장 기록을 찾지 못했어요. 잠시 후 다시 확인하거나 아래에서 검토 대기 기록을 확인해 주세요.");
        router.refresh();
        return;
      }
      forgetReviewRequest(owner, requestId);
      setNotice(`${receipt.reviewed}건의 검토가 서버에 저장됐어요. ${formatKoreanDate(receipt.recordedAt)}`);
      onConfirmed();
      router.refresh();
    } catch {
      if (!current.signal.aborted) setNotice("저장 결과를 읽지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      controller.current = null;
      if (!current.signal.aborted) setBusy(undefined);
    }
  }

  if (!items.length && !notice) return null;
  return <section className="panel" aria-label="검토 저장 결과 확인">
    <h3>검토 저장 결과 확인</h3>
    {items.map(item => <div className="button-row" key={item.requestId}>
      <span>{item.count}건 검토 요청 · {formatKoreanDate(new Date(item.savedAt).toISOString())}</span>
      <button type="button" className="button button-outline" disabled={disabled || !!busy} onClick={() => void check(item.requestId)}>
        {busy === item.requestId ? "저장 결과 확인 중…" : "저장 결과 확인"}
      </button>
    </div>)}
    {notice && <div role="status">
      <p>{notice}</p>
      {writing !== undefined && reading !== undefined && <p>현재 검토 대기 · 글쓰기 {writing}건 · 완독 {reading}건</p>}
    </div>}
  </section>;
}
