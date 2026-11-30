import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { accountReady } from "@/lib/account-access";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { reviewReceiptResponse } from "@/lib/teacher-review-receipts";

export async function GET(request: NextRequest) {
  const reply = (body: unknown, status = 200) => NextResponse.json(body, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
  try {
    const profile = await getCurrentProfile();
    if (!accountReady(profile) || profile.role !== "teacher" ||
      request.headers.get("x-bookforest-actor") !== profile.id) return reply({}, 404);
    const id = z.uuid().safeParse(request.nextUrl.searchParams.get("request"));
    if (!id.success) return reply({}, 400);
    const client = await createClient();
    const { data, error } = await client.rpc("teacher_review_receipt", { p_request_id: id.data })
      .abortSignal(AbortSignal.timeout(8000));
    if (error?.message === "BF_FORBIDDEN") return reply({}, 404);
    if (!error) return reply(reviewReceiptResponse.parse({ receipt: data }));
  } catch {}
  return reply({}, 503);
}
