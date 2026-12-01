"use server";
import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import {
  toolInput,
  toolPayloads,
  toolError,
  type Evidence,
} from "@/lib/classroom-tools";
import { z } from "zod";
import { assignmentReceiptInput, knownActivityAssignmentFailure } from "@/lib/workshop-assignment-recovery";
import { workshopSubmissionReceipt, workshopSubmissionReceiptInput } from "@/lib/workshop-submission-recovery";
export async function classroomToolCommand(input: unknown) {
  try {
    const v = toolInput.parse(input),
      p = await requireProfile();
    if (p.id !== v.owner) throw Error("BF_ACCOUNT_CHANGED");
    const payload = toolPayloads[v.command].parse(v.payload),
      c = await createClient(),
      r = await c.rpc("classroom_tool_command", {
        p_command: v.command,
        p_classroom: v.classroom,
        p_payload: payload,
        p_request: v.request,
      });
    if (r.error || !r.data) throw r.error ?? Error("EMPTY_RESULT");
    revalidatePath("/classroom");
    revalidatePath("/hub");
    return {
      ok: true,
      message: "저장했어요. 최신 기록에 반영되었습니다.",
      data: r.data as Record<string, unknown>,
    };
  } catch (e) {
    return { ok: false, message: toolError(e), data: null, definitive: knownActivityAssignmentFailure(e) };
  }
}

export async function classroomAssignmentReceipt(input: unknown) {
  try {
    const v = assignmentReceiptInput.parse(input);
    const p = await requireProfile();
    if (p.id !== v.owner || p.role !== "teacher") throw Error("BF_FORBIDDEN");
    const c = await createClient();
    const r = await c.rpc("workshop_assignment_receipt", {
      p_classroom: v.classroom,
      p_request: v.request,
      p_payload: v.payload,
    }).abortSignal(AbortSignal.timeout(8000));
    if (r.error) throw r.error;
    return { ok: true as const, id: z.uuid().nullable().parse(r.data) };
  } catch (e) {
    return { ok: false as const, message: toolError(e) };
  }
}

export async function classroomSubmissionReceipt(input: unknown) {
  try {
    const v = workshopSubmissionReceiptInput.parse(input);
    const p = await requireProfile();
    if (p.id !== v.owner || p.role !== "student" || p.consent_status !== "verified")
      throw Error("BF_FORBIDDEN");
    const c = await createClient();
    const r = await c.rpc("workshop_submission_receipt", {
      p_classroom: v.classroom,
      p_activity: v.activity,
      p_base_version: v.baseVersion,
      p_request: v.request,
    }).abortSignal(AbortSignal.timeout(8000));
    if (r.error) throw r.error;
    const receipt = workshopSubmissionReceipt.parse(r.data);
    if (receipt && receipt.version !== v.baseVersion + 1) throw Error("RECEIPT_MISMATCH");
    return { ok: true as const, receipt };
  } catch (e) {
    return { ok: false as const, message: toolError(e) };
  }
}

export async function classroomEvidence(
  input: unknown,
): Promise<{ ok: true; data: Evidence } | { ok: false; message: string }> {
  try {
    const v = z
        .object({ owner: z.uuid(), classroom: z.uuid(), student: z.uuid() })
        .strict()
        .parse(input),
      p = await requireProfile();
    if (p.id !== v.owner) throw Error("BF_ACCOUNT_CHANGED");
    const c = await createClient(),
      r = await c.rpc("classroom_evidence", {
        p_classroom: v.classroom,
        p_student: v.student,
      });
    if (r.error) throw r.error;
    return { ok: true, data: r.data as Evidence };
  } catch (e) {
    return { ok: false, message: toolError(e) };
  }
}
