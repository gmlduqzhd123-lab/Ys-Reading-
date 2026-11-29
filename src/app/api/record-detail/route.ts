import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { accountReady } from "@/lib/account-access";
import { getCurrentProfile } from "@/lib/auth";
import { recordKinds } from "@/lib/classroom-insights";
import { createClient } from "@/lib/supabase/server";

const lookup = z.object({ id: z.uuid(), classroom: z.uuid(), kind: z.enum(recordKinds) });
const headers = { "Cache-Control": "private, no-store" };
const hidden = () => NextResponse.json({ error: "이 기록을 열 수 없어요." }, { status: 404, headers });

export async function GET(request: NextRequest) {
  try {
    const profile = await getCurrentProfile();
    if (!accountReady(profile) || (profile.role === "student" && profile.consent_status !== "verified") ||
      request.headers.get("x-bookforest-actor") !== profile.id) return hidden();
    const query = request.nextUrl.searchParams;
    const input = lookup.safeParse({ id: query.get("id"), classroom: query.get("classroom"), kind: query.get("kind") });
    if (!input.success || (input.data.kind === "draft" && profile.role !== "student")) return hidden();
    const client = await createClient();
    let visible = client.from("learning_record_index").select("body,question")
      .eq("id", input.data.id).eq("kind", input.data.kind).eq("classroom_id", input.data.classroom);
    if (profile.role === "student") visible = visible.eq("student_id", profile.id);
    const { data, error } = await visible.maybeSingle();
    if (!error) return data ? NextResponse.json(data, { headers }) : hidden();
  } catch {}
  return NextResponse.json({ error: "기록을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요." }, { status: 503, headers });
}
