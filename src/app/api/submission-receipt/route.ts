import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { accountReady } from "@/lib/account-access";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const lookup = z.object({ assignment: z.uuid(), request: z.uuid() });
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  try {
    const profile = await getCurrentProfile();
    if (!accountReady(profile) || profile.role !== "student" || profile.consent_status !== "verified" ||
      request.headers.get("x-bookforest-actor") !== profile.id)
      return NextResponse.json({ error: "학생 계정을 다시 확인해 주세요." }, { status: 403, headers });
    const input = lookup.safeParse({
      assignment: request.nextUrl.searchParams.get("assignment"),
      request: request.nextUrl.searchParams.get("request"),
    });
    if (!input.success)
      return NextResponse.json({ error: "제출 요청을 확인해 주세요." }, { status: 400, headers });
    const client = await createClient();
    const { data, error } = await client.from("submissions")
      .select("id,version,created_at")
      .eq("student_id", profile.id)
      .eq("assignment_id", input.data.assignment)
      .eq("request_id", input.data.request)
      .maybeSingle();
    if (!error) return NextResponse.json({ receipt: data }, { headers });
  } catch {}
  return NextResponse.json({ error: "접수 결과를 읽지 못했어요." }, { status: 503, headers });
}
