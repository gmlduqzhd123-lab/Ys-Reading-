import { NextRequest, NextResponse } from "next/server";
import { accountReady } from "@/lib/account-access";
import { getCurrentProfile } from "@/lib/auth";
import { recordLookupSchema } from "@/lib/classroom-insights";
import { readVisibleRecord } from "@/lib/record-detail-server";

const headers = { "Cache-Control": "private, no-store" };
const hidden = () => NextResponse.json({ error: "이 기록을 열 수 없어요." }, { status: 404, headers });

export async function GET(request: NextRequest) {
  try {
    const profile = await getCurrentProfile();
    if (!accountReady(profile) || (profile.role === "student" && profile.consent_status !== "verified") ||
      request.headers.get("x-bookforest-actor") !== profile.id) return hidden();
    const query = request.nextUrl.searchParams;
    const input = recordLookupSchema.safeParse({ id: query.get("id"), classroom: query.get("classroom"), kind: query.get("kind") });
    if (!input.success) return hidden();
    const record = await readVisibleRecord(profile, input.data);
    return record ? NextResponse.json({ body: record.body, question: record.question }, { headers }) : hidden();
  } catch {}
  return NextResponse.json({ error: "기록을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요." }, { status: 503, headers });
}
