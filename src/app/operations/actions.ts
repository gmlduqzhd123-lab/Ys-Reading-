"use server";
import { createClient } from "@/lib/supabase/server";
import { getSupabaseConfig } from "@/lib/supabase/config";
import { operationsError } from "@/lib/operations";
import { parseAccountInput } from "../../../supabase/functions/_shared/account-worker";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { teacherRequestCookie } from "@/lib/classroom-entry";

export async function operationsCommand(
  command: string,
  payload: Record<string, unknown>,
  requestId: string,
) {
  try {
    const client = await createClient();
    const {
      data: { user },
    } = await client.auth.getUser();
    if (!user) throw new Error("BF_UNAUTHENTICATED");
    const { data, error } = await client.rpc("operations_command", {
      p_command: command,
      p_payload: payload,
      p_request_id: requestId,
    });
    if (error) throw error;
    if (command === "teacher_request") {
      (await cookies()).set(teacherRequestCookie(user.id), "1", {
        httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
        path: "/account", maxAge: 30 * 86400,
      });
    }
    revalidatePath("/operations");
    revalidatePath("/account");
    revalidatePath("/hub");
    revalidatePath("/app");
    return { ok: true, message: command === "teacher_request" ? "교사 권한 확인을 요청했어요." : "처리했습니다.", data };
  } catch (error) {
    return { ok: false, message: operationsError(error), data: null };
  }
}
export async function accountOperation(value: unknown, resume = false) {
  let passwordRequestStarted = false;
  try {
    const input = parseAccountInput(value);
    const client = await createClient();
    const {
      data: { user },
    } = await client.auth.getUser();
    if (!user) throw new Error("BF_UNAUTHENTICATED");
    const {
      data: { session },
    } = await client.auth.getSession();
    if (!session) throw new Error("BF_UNAUTHENTICATED");
    const config = getSupabaseConfig()!;
    passwordRequestStarted = input.kind === "change_password";
    const response = await fetch(
      `${config.url}/functions/v1/account-operations`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          apikey: config.key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          resume === true ? { ...input, kind: "resume_students" } : input,
        ),
        cache: "no-store",
        signal: AbortSignal.timeout(55000),
      },
    );
    if (passwordRequestStarted && response.status >= 500) throw Error("BF_PASSWORD_RESPONSE_UNCERTAIN");
    const result = await response.json();
    if (input.kind !== "change_password") {
      revalidatePath("/operations");
      revalidatePath("/account");
    }
    if (result.ok) {
      if (input.kind === "change_password") {
        const { error } = await client.auth.signOut();
        if (error) throw error;
      }
      return {
        ok: true,
        message:
          input.kind === "change_password"
            ? "비밀번호를 바꿨어요. 새 비밀번호로 다시 로그인해 주세요."
            : "처리를 완료했습니다.",
        completed: Number(result.completed ?? 1),
      };
    }
    return {
      ok: false,
      message: result.code
        ? operationsError(new Error(result.code))
        : `${Number(result.completed ?? 0)}/${Number(result.total ?? 1)}건 완료. 같은 입력으로 다시 시도하면 완료한 계정은 건너뜁니다.`,
      completed: Number(result.completed ?? 0),
    };
  } catch (error) {
    if (passwordRequestStarted)
      return { ok: false, message: "비밀번호 변경 결과를 확인하지 못했어요. 연결이 돌아오면 새 비밀번호로 로그인해 변경 여부를 확인해 주세요.", completed: 0, recheckPassword: true };
    return { ok: false, message: operationsError(error), completed: 0 };
  }
}

export async function closeSessionForPasswordCheck() {
  try {
    const client = await createClient();
    const { error } = await client.auth.signOut({ scope: "local" });
    return { ok: !error };
  } catch {
    return { ok: false };
  }
}
export async function deletionPreview(id: string) {
  try {
    const client = await createClient();
    const { data, error } = await client.rpc("deletion_preview", { p_id: id });
    if (error) throw error;
    return {
      ok: true,
      data: data as {
        reading_logs: number;
        participation_records?: number;
        submissions: number;
        plaza_posts: number;
        ledger: number;
        auth_account: boolean;
        retention_eligible: boolean;
      },
      message: "",
    };
  } catch (error) {
    return { ok: false, data: null, message: operationsError(error) };
  }
}
