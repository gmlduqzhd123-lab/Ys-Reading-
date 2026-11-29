"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import type { LearningReadIssue as Issue } from "@/lib/learning-queues";

export function LearningReadIssue({ issue, resource }: { issue: Issue; resource: "검색 결과" | "검토함" }) {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  return <div className="notice" role="status" aria-busy={refreshing}>
    <p>{issue === "access" ? "선택한 학급의 열람 권한을 확인해 주세요."
      : (resource === "검색 결과" ? "검색 결과를" : "검토함을") + " 불러오지 못했어요. 현재 조건으로 다시 시도할 수 있어요."}</p>
    <button type="button" className="button button-outline" disabled={refreshing}
      onClick={() => start(() => router.refresh())}>
      {refreshing ? resource + " 확인 중…" : resource + " 다시 불러오기"}
    </button>
  </div>;
}
