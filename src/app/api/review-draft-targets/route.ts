import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { accountReady } from "@/lib/account-access";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const targets = z.object({
  classroom: z.uuid().nullable(),
  kind: z.enum(["reading", "writing"]),
  ids: z.array(z.uuid()).min(1).max(20),
});

export async function GET(request: NextRequest) {
  const reply = (body: unknown, status = 200) => NextResponse.json(body, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
  try {
    const profile = await getCurrentProfile();
    if (!accountReady(profile) || profile.role !== "teacher" ||
      request.headers.get("x-bookforest-actor") !== profile.id) return reply({}, 404);
    const query = request.nextUrl.searchParams;
    const input = targets.safeParse({
      classroom: query.get("classroom") || null, kind: query.get("kind"), ids: query.getAll("id"),
    });
    if (!input.success) return reply({}, 400);
    const { classroom, kind, ids } = input.data;
    const client = await createClient();
    const { data, error } = await client.rpc("review_draft_targets", {
      p_classroom: classroom, p_kind: kind, p_ids: ids,
    });
    if (error?.message === "BF_FORBIDDEN") return reply({}, 403);
    if (!error && Array.isArray(data)) return reply(data);
  } catch {}
  return reply({}, 503);
}
