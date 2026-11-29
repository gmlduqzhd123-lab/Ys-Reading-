import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { accountReady } from "@/lib/account-access";
import { googleCallback, googleCancel, type GoogleExportScope } from "@/lib/google-drive";
import { appOrigin } from "@/lib/request-origin";
import { hubHref } from "@/lib/hub-navigation";
import { loginEntry } from "@/lib/login-entry";
export async function GET(r: NextRequest) {
  const destination = (notice: string, scope?: GoogleExportScope) =>
    NextResponse.redirect(
      new URL(
        scope ? hubHref("exports", scope.classroom, {
          google: notice, ...(scope.page ? { page: scope.page } : {}), ...(scope.kind ? { exportKind: scope.kind } : {}),
        }) : "/hub?tab=exports&google=" + notice,
        appOrigin(r.url, r.headers.get("host")),
      ),
    );
  const p = await getCurrentProfile();
  if (!p || (p.session_fresh === false && p.account_active !== false && !p.must_change_password))
    return NextResponse.redirect(new URL(
      loginEntry({ teacher: true, next: "/hub?tab=exports&google=expired", notice: "export-relogin" }),
      appOrigin(r.url, r.headers.get("host")),
    ));
  if (!accountReady(p) || p.role !== "teacher")
    return NextResponse.json({ error: "교사 계정으로 로그인해 주세요." }, { status: 403 });
  try {
    const code = r.nextUrl.searchParams.get("code"),
      state = r.nextUrl.searchParams.get("state");
    const denied = r.nextUrl.searchParams.get("error");
    if (denied) {
      const scope = await googleCancel(p.id, state ?? "");
      return destination(
        denied === "admin_policy_enforced" ||
          r.nextUrl.searchParams.get("error_subtype") ===
            "admin_policy_enforced"
          ? "school-policy"
          : denied === "access_denied"
            ? "cancelled"
            : "failed",
        scope,
      );
    }
    if (!code || !state) throw new Error("GOOGLE_STATE_INVALID");
    return destination("connected", await googleCallback(p.id, code, state));
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    return destination(
      code === "GOOGLE_STATE_INVALID"
        ? "expired"
        : code === "GOOGLE_NOT_CONFIGURED"
          ? "configuration"
          : "failed",
      code === "GOOGLE_AUTH_FAILED" && error instanceof Error ? error.cause as GoogleExportScope : undefined,
    );
  }
}
