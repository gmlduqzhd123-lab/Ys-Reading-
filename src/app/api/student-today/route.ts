import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { accountReady } from "@/lib/account-access";
import { getCurrentProfile } from "@/lib/auth";
import { loadRecentReceipts, loadStudentMissions } from "@/lib/learning-queues-server";
import { createClient } from "@/lib/supabase/server";
import type { Classroom } from "@/lib/data";

const lookup = z.object({
  classroom: z.uuid().nullable(),
  page: z.coerce.number().int().min(1).max(100000),
  section: z.enum(["missions", "receipts"]),
});

export async function GET(request: NextRequest) {
  const reply = (body: unknown, status = 200) => NextResponse.json(body, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
  try {
    const profile = await getCurrentProfile();
    if (!accountReady(profile) || profile.role !== "student" || profile.consent_status !== "verified" ||
      request.headers.get("x-bookforest-actor") !== profile.id) return reply({}, 404);
    const query = request.nextUrl.searchParams;
    const input = lookup.safeParse({ classroom: query.get("classroom") || null, page: query.get("page"), section: query.get("section") });
    if (!input.success) return reply({}, 400);
    const client = await createClient();
    const scope = input.data.classroom;
    let classroom: Pick<Classroom, "id" | "term_state"> | undefined;
    if (scope) {
      const { data, error } = await client.from("classrooms").select("id,term_state").eq("id", scope)
        .abortSignal(AbortSignal.timeout(4000)).maybeSingle();
      if (error) return reply({}, 503);
      if (!data) return reply({}, 404);
      classroom = data;
    }
    if (input.data.section === "receipts") {
      const receipts = await loadRecentReceipts(client, profile.id, classroom?.id);
      return receipts === null ? reply({}, 503) : reply({ receipts });
    }
    const missions = await loadStudentMissions(client, profile.id, input.data.page, classroom);
    return missions.issue === "unavailable" ? reply({}, 503) : reply({ missions });
  } catch {
    return reply({}, 503);
  }
}
