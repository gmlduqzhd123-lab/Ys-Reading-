import { NextRequest, NextResponse } from "next/server";
import { accountOperation, closeSessionForPasswordCheck } from "@/app/operations/actions";
import { getCurrentProfile } from "@/lib/auth";
import { sameOrigin } from "@/lib/request-origin";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(request: NextRequest) {
  if (!sameOrigin(request))
    return NextResponse.json({ ok: false, message: "잘못된 요청입니다." }, { status: 403, headers });

  const input = await request.json().catch(() => null);
  if (input?.kind !== "change_password" && input?.kind !== "check_password")
    return NextResponse.json({ ok: false, message: "요청 내용을 확인해 주세요." }, { status: 400, headers });

  const profile = await getCurrentProfile();
  if (profile && request.headers.get("x-bookforest-actor") !== profile.id)
    return NextResponse.json({
      ok: false, message: "로그인 계정이 바뀌었어요. 계정 화면을 다시 열어 주세요.",
    }, { status: 409, headers });
  if (input.kind === "check_password")
    return NextResponse.json(profile ? await closeSessionForPasswordCheck() : { ok: true }, { headers });
  if (!profile)
    return NextResponse.json({
      ok: false, message: "계정 연결을 확인하지 못했어요. 다시 로그인해 주세요.", recheckPassword: true,
    }, { status: 401, headers });

  // A separate HTTP response lets the client process the result before
  // rendering the account page again with the changed session cookies.
  return NextResponse.json(await accountOperation(input), { headers });
}
