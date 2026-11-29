import { test, expect } from "@playwright/test";
import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";
import JSZip from "jszip";
import {watchBrowserErrors} from "./browser-errors";
const f = JSON.parse(fs.readFileSync("e2e/.runtime/fixtures.json", "utf8"));
test("class context, 28-record split export, resume and learning notification", async ({
  page,
}) => {
  const checkBrowser=watchBrowserErrors(page);
  await page.goto("/login");
  await page
    .getByLabel("학생 아이디 또는 선생님 이메일", { exact: true })
    .fill(f.accounts[1].email);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill(f.accounts[1].password);
  await page
    .getByRole("button", { name: "내 교실로 들어가기", exact: true })
    .click();
  await expect(page).toHaveURL(/\/hub/);
  await page
    .getByLabel("지금 보고 있는 학급", { exact: true })
    .selectOption(f.classroom);
  await expect(page).toHaveURL(new RegExp("classroom=" + f.classroom));
  await page.locator(".workspace-more > summary").click();
  await page.getByRole("navigation", { name: "추가 책숲 활동" })
    .getByRole("link", { name: "기록·글 내보내기", exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp("tab=exports.*classroom=" + f.classroom),
  );
  const readClient = createClient(f.url, f.key, { auth: { persistSession: false } });
  const access = await readClient.auth.signInWithPassword({
    email: f.accounts[1].email, password: f.accounts[1].password,
  });
  expect(access.error?.name ?? null).toBeNull();
  const exportRead = (columns: string) => readClient.from("reading_logs").select(columns)
    .eq("classroom_id", f.classroom).order("created_at", { ascending: false }).order("id").range(0, 100);
  const [{ data: full, error: fullError }, { data: summaries, error: summaryError }] = await Promise.all([
    exportRead("*"), exportRead("id,student_id,title:book->>title,read_on"),
  ]);
  expect(fullError?.code ?? null).toBeNull();
  expect(summaryError?.code ?? null).toBeNull();
  expect(full).toHaveLength(101);
  expect(summaries).toHaveLength(101);
  const fullBytes = Buffer.byteLength(JSON.stringify(full));
  const summaryBytes = Buffer.byteLength(JSON.stringify(summaries));
  expect(summaryBytes).toBeLessThan(fullBytes / 2);
  expect((await page.content()).includes("CI 목록에서 제외하는 긴 본문")).toBe(false);
  // Preserve the real connection response and its state cookie. Redirect
  // straight back with the consent denial Google would send.
  let expireDuringGoogle = false;
  await page.route(url => url.pathname === "/api/google/connect", async route => {
    const start = await route.fetch({ maxRedirects: 0 });
    expect(start.status()).toBe(307);
    const oauth = new URL(start.headers().location);
    expect(oauth.origin).toBe("https://accounts.google.com");
    const callback = new URL(oauth.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", expireDuringGoogle ? "ci-invalid-state" : oauth.searchParams.get("state")!);
    callback.searchParams.set("error", "access_denied");
    if (expireDuringGoogle) await page.context().clearCookies({ name: /^sb-.+-auth-token(?:\.\d+)?$/ });
    await route.fulfill({ response: start, headers: { ...start.headers(), location: callback.href } });
  });
  const choice = page.locator("#file-export-choice");
  const oneRecord = choice.getByRole("checkbox", { name: /CI 묶음 기록 28/ });
  await oneRecord.check();
  await choice.getByLabel("기록장·작품집 제목").fill("CI 연결 후 기록장");
  await choice.getByLabel("파일에 작성자 표시 이름 포함").check();
  const startPaging = performance.now();
  await choice.getByRole("link", { name: "다음 기록", exact: true }).click();
  await expect(page).toHaveURL(/page=2/);
  const olderRecord = choice.getByRole("checkbox", { name: /CI 다음 페이지 기록/ });
  await expect(olderRecord).toBeVisible();
  console.log(`Export listing isolated fixture: ${fullBytes} B full rows, ${summaryBytes} B summaries, ${Math.round(performance.now() - startPaging)} ms to page 2`);
  await olderRecord.check();
  await expect(choice.getByText("선택한 기록 2건")).toBeVisible();
  await expect(choice.getByLabel("기록장·작품집 제목")).toHaveValue("CI 연결 후 기록장");
  await page.reload();
  await expect(olderRecord).toBeChecked();
  await expect(choice.getByText("선택한 기록 2건")).toBeVisible();
  await expect(choice.getByLabel("기록장·작품집 제목")).toHaveValue("CI 연결 후 기록장");
  await choice.getByRole("link", { name: "이전 기록", exact: true }).click();
  await expect(oneRecord).toBeChecked();
  await choice.getByRole("link", { name: "다음 기록", exact: true }).click();
  await expect(olderRecord).toBeChecked();
  await page.getByRole("radio", { name: "Google Drive", exact: true }).check();
  await expect(choice.getByText("선택한 기록 2건")).toBeVisible();
  await page.getByRole("link", { name: "교사 Google 계정 연결" }).click();
  await expect(page).toHaveURL(/google=cancelled/);
  await expect(olderRecord).toBeChecked();
  await expect(choice.getByText("선택한 기록 2건")).toBeVisible();
  await expect(page.getByRole("radio", { name: "파일 저장", exact: true })).toBeChecked();
  await expect(choice.getByLabel("기록장·작품집 제목")).toHaveValue("CI 연결 후 기록장");
  await expect(choice.getByLabel("파일에 작성자 표시 이름 포함")).not.toBeChecked();
  expireDuringGoogle = true;
  await page.getByRole("radio", { name: "Google Drive", exact: true }).check();
  await page.getByRole("link", { name: "교사 Google 계정 연결" }).click();
  await expect(page.getByText(/기록을 내보내던 교사 계정으로 다시 로그인/)).toBeVisible();
  const password = page.locator(".login-password-option");
  await password.locator("summary").click();
  await password.getByLabel("선생님 이메일", { exact: true }).fill(f.accounts[1].email);
  await password.getByLabel("비밀번호", { exact: true }).fill(f.accounts[1].password);
  await password.getByRole("button", { name: "비밀번호로 로그인", exact: true }).click();
  await expect(page).toHaveURL(/google=expired.*page=2/);
  await expect(olderRecord).toBeChecked();
  await expect(choice.getByText("선택한 기록 2건")).toBeVisible();
  await expect(choice.getByLabel("기록장·작품집 제목")).toHaveValue("CI 연결 후 기록장");
  const csvDownload = page.waitForEvent("download");
  await choice.getByRole("button", { name: "표로 저장 · CSV" }).click();
  const csvFile = await csvDownload;
  expect(csvFile.suggestedFilename()).toMatch(/\.csv$/);
  const csv = fs.readFileSync((await csvFile.path())!, "utf8").split("\r\n");
  expect(csv[1]).toContain("CI 묶음 기록 28");
  expect(csv[2]).toContain("CI 다음 페이지 기록");
  expect(csv[2]).toContain("내보내기 마지막 페이지 확인");
  const crossClass = await page.request.post("/api/export", {
    headers: { origin: "http://127.0.0.1:3096", "x-bookforest-actor": f.accounts[1].id },
    data: {
      kind: "reading", ids: [f.olderExportId], classroom: f.workshop.classroom,
      title: "CI 다른 학급 범위", format: "csv", requestId: crypto.randomUUID(),
    },
  });
  expect(crossClass.status()).toBe(403);
  await page.getByRole("radio", { name: "학급 묶음", exact: true }).check();
  await page.getByLabel("묶음 제목", { exact: true }).fill("CI 학기 묶음");
  await page.getByLabel("기록 시작 날짜", { exact: true }).fill("2024-02-01");
  await page.getByLabel("기록 끝 날짜", { exact: true }).fill("2024-02-28");
  const downloaded: import("@playwright/test").Download[] = [];
  page.on("download", (d) => downloaded.push(d));
  await page
    .getByRole("button", { name: "조건에 맞는 묶음 만들기", exact: true })
    .click();
  await expect(page.getByText("ZIP 생성을 서버에 등록했어요. 탭을 닫아도 계속되며 완료 후 아래에서 받을 수 있습니다.",{exact:true})).toBeVisible();
  // The browser no longer drives generation. Reload while the server job runs.
  await page.reload();
  await expect(page.getByRole("radio", { name: "학급 묶음", exact: true })).toBeChecked();
  await expect(
    page.getByText("28건 · 2/2개 파일 생성", { exact: true }),
  ).toBeVisible({timeout:90000});
  const firstDownload=page.waitForEvent("download");
  await page.getByRole("link",{name:"ZIP 받기",exact:true}).click();await firstDownload;
  expect(downloaded).toHaveLength(1);
  const paths = await Promise.all(downloaded.map((d) => d.path()));
  expect(downloaded[0].suggestedFilename()).toBe("책숲-기록묶음.zip");
  const zip=await JSZip.loadAsync(fs.readFileSync(paths[0]!));
  const files=Object.keys(zip.files);expect(files).toHaveLength(2);
  const document = await JSZip.loadAsync(await zip.file(files[0])!.async("uint8array"));
  expect(await document.file("word/document.xml")!.async("text")).toContain(
    "CI 묶음 기록",
  );
  await page.reload();
  await expect(
    page.getByText("28건 · 2/2개 파일 생성", { exact: true }),
  ).toBeVisible();
  const resumed=page.waitForEvent("download");
  await page.getByRole("link",{name:"ZIP 받기",exact:true}).click();
  const resumedFile=await resumed;
  expect(resumedFile.suggestedFilename()).toBe("책숲-기록묶음.zip");
  const resumedZip=await JSZip.loadAsync(fs.readFileSync((await resumedFile.path())!));
  expect(Object.keys(resumedZip.files)).toEqual(files);
  const baseline = page.waitForResponse(
    (r) => r.url().includes("/api/learning-changes") && r.status() === 200,
  );
  await page.goto("/hub?tab=overview");
  const initialVersion = (await (await baseline).json()).token;
  await expect(
    page.getByLabel("지금 보고 있는 학급", { exact: true }),
  ).toHaveValue(f.classroom);
  const student = createClient(f.url, f.key, {
    auth: { persistSession: false },
  });
  const login = await student.auth.signInWithPassword({
    email: f.mobile.loginId + "@students.bookforest.invalid",
    password: f.mobile.password,
  });
  expect(login.error).toBeNull();
  const added = await student.rpc("hub_command", {
    p_command: "reading_save",
    p_payload: {
      classroomId: f.classroom,
      book: { title: "CI 새 활동 알림" },
      readOn: new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Asia/Seoul",
      }).format(new Date()),
      status: "reading",
      thought: "새 기록 갱신 알림을 검증하는 합성 생각입니다.",
    },
    p_request_id: crypto.randomUUID(),
  });
  expect(added.error).toBeNull();
  const followUp = page.waitForResponse(async (r) => {
    if (!r.url().includes("/api/learning-changes") || r.status() !== 200)
      return false;
    try {
      return (await r.json()).token !== initialVersion;
    } catch {
      return false;
    }
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await followUp;
  await expect(
    page.getByText(
      "새 기록·제출·피드백이 있어요. 현재 입력은 그대로 두고 있습니다.",
      { exact: true },
    ),
  ).toBeVisible({ timeout: 10000 });
  await page
    .getByRole("button", { name: "새 활동 불러오기", exact: true })
    .click();
  await expect(
    page.getByText(
      "새 기록·제출·피드백이 있어요. 현재 입력은 그대로 두고 있습니다.",
      { exact: true },
    ),
  ).toHaveCount(0);
  checkBrowser();
});
