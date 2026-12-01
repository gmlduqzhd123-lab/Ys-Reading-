import fs from "node:fs";
import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";
import JSZip from "jszip";
import { test, expect } from "./checked-test";
import { watchBrowserErrors } from "./browser-errors";

const fixture = JSON.parse(fs.readFileSync("e2e/.runtime/fixtures.json", "utf8"));

async function enter(page: Page, id: string, password: string) {
  await page.getByLabel("학생 아이디 또는 선생님 이메일", { exact: true }).fill(id);
  await page.getByLabel("비밀번호", { exact: true }).fill(password);
  await page.getByRole("button", { name: "내 교실로 들어가기", exact: true }).click();
}

// Wait for the real app response before simulating its loss in the browser.
// This keeps the write/read boundary exercised in every browser engine.
async function loseNextReply(page: Page, path: string, method: "GET" | "POST", status: number) {
  await page.evaluate(({ path, method, status }) => {
    const browserFetch = window.fetch;
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : undefined;
      const url = new URL(request?.url ?? String(input), location.origin);
      const verb = init?.method ?? request?.method ?? "GET";
      if (url.origin !== location.origin || url.pathname !== path || verb !== method)
        return browserFetch(input, init);
      window.fetch = browserFetch;
      const response = await browserFetch(input, init);
      if (!response.ok || (method === "POST" && !(await response.clone().json()).ok)) return response;
      performance.mark("fixture-lost-reply:" + path);
      return new Response(JSON.stringify({ error: "CI response lost" }), {
        status, headers: { "Content-Type": "application/json" },
      });
    };
  }, { path, method, status });
}

test("initial password setup returns to the original mission", async ({ page, runtimeCheck }, info) => {
  const { classroom, assignment, firstLogins } = fixture.navigation;
  const student = firstLogins[info.project.name];
  const mission = "/app/work/" + assignment + "?classroom=" + classroom;
  const today = "/hub?tab=today&classroom=" + classroom;
  runtimeCheck.phase("open-direct-mission");
  await page.goto(mission);
  await expect(page).toHaveURL(/\/login\?/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(mission);
  runtimeCheck.phase("recover-failed-login-request");
  await expect(page.getByRole("button", { name: "내 교실로 들어가기", exact: true })).toBeEnabled();
  await page.evaluate(() => {
    const browserFetch = window.fetch;
    window.fetch = (input, init) => {
      const request = input instanceof Request ? input : undefined;
      const url = new URL(request?.url ?? String(input), location.href);
      const method = init?.method ?? request?.method ?? "GET";
      const headers = new Headers(init?.headers ?? request?.headers);
      if (url.origin !== location.origin || url.pathname !== "/login" || method !== "POST" || !headers.has("next-action"))
        return browserFetch(input, init);
      window.fetch = browserFetch;
      performance.mark("fixture-interrupted-login");
      return Promise.resolve(new Response("CI connection interrupted", {
        status: 503,
        headers: { "Content-Type": "text/plain" },
      }));
    };
  });
  await enter(page, student.loginId, student.password);
  await expect(page.getByRole("alert").filter({ hasText: "로그인 응답을 확인하지 못했어요." })).toBeVisible();
  expect(await page.evaluate(() => performance.getEntriesByName("fixture-interrupted-login").length)).toBe(1);
  await expect(page.getByLabel("학생 아이디 또는 선생님 이메일", { exact: true })).toHaveValue(student.loginId);
  await expect(page.getByLabel("비밀번호", { exact: true })).toHaveValue("");
  expect(new URL(page.url()).searchParams.get("next")).toBe(mission);
  runtimeCheck.phase("initial-login");
  await enter(page, student.loginId, student.password);
  await expect(page.getByRole("heading", { name: "비밀번호 바꾸기" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("next")).toBe(mission);
  await page.getByLabel("현재 비밀번호", { exact: true }).fill(student.password);
  await page.getByLabel("새 비밀번호", { exact: true }).fill(student.nextPassword);
  await page.getByLabel("새 비밀번호 확인", { exact: true }).fill(student.nextPassword);
  runtimeCheck.phase("change-password");
  const losePasswordResponse = info.project.name === "chromium";
  if (losePasswordResponse) {
    let loseResponse = true;
    await page.route(url => url.pathname === "/api/account/password", async route => {
      if (!loseResponse || route.request().method() !== "POST") return route.continue();
      loseResponse = false;
      const saved = await route.fetch({ maxRedirects: 0 });
      expect(saved.status()).toBe(200);
      await route.fulfill({ status: 502, contentType: "text/plain", body: "CI response lost after update" });
    });
  }
  await page.getByRole("button", { name: "비밀번호 변경", exact: true }).click();
  if (losePasswordResponse) {
    await page.getByRole("button", { name: "새 비밀번호로 로그인해 확인", exact: true }).click();
    await expect(page.getByText(/새 비밀번호로 먼저 로그인해 보세요/)).toBeVisible();
  } else {
    await expect(page.getByText("새 비밀번호로 다시 로그인해 주세요.", { exact: true })).toBeVisible({ timeout: 15000 });
  }
  expect(new URL(page.url()).searchParams.get("next")).toBe(mission);
  runtimeCheck.phase("login-and-open-mission");
  await enter(page, student.loginId, student.nextPassword);
  await expect(page).toHaveURL(mission);
  await expect(page.getByRole("link", { name: "오늘 할 일로 돌아가기" })).toHaveAttribute(
    "href", "/hub?tab=today&classroom=" + classroom,
  );
  runtimeCheck.phase("recover-written-submission-receipt");
  const passphrase = "ci-only-receipt-vault-2026";
  await page.getByText("개인 기기 암호화 초안 보관", { exact: true }).click();
  await page.getByLabel("본인만 사용하는 개인 기기입니다", { exact: true }).check();
  await page.getByLabel("기기 보관 암호", { exact: true }).fill(passphrase);
  await page.getByLabel("기기 보관 암호 다시 입력", { exact: true }).fill(passphrase);
  await page.getByRole("button", { name: "이 개인 기기에 암호화 보관 설정", exact: true }).click();
  await expect(page.getByRole("button", { name: "기기 초안 보관 잠그기", exact: true })).toBeVisible();
  const title = "연결이 끊긴 뒤 확인한 책숲 글";
  const text = "선생님께 접수했는지 새로고침한 뒤에 확인하는 합성 글입니다.";
  await page.getByLabel("글 제목", { exact: true }).fill(title);
  await page.getByLabel("생각을 펼쳐 보세요", { exact: true }).fill(text);
  await expect(page.getByText(/저장했어요/).first()).toBeVisible();
  await loseNextReply(page, "/api/submission-receipt", "POST", 502);
  await page.getByRole("button", { name: "선생님께 제출하기", exact: true }).click();
  await expect(page.getByRole("button", { name: "접수 결과 확인", exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText("접수 확인 정보를 개인 기기 보관함에 암호화해 저장했어요.", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => performance.getEntriesByName("fixture-lost-reply:/api/submission-receipt").length)).toBe(1);
  runtimeCheck.phase("recover-receipt-in-reopened-tab");
  const reopened = await page.context().newPage();
  const reopenedErrors = watchBrowserErrors(reopened);
  await reopenedErrors.ready;
  try {
    await reopened.goto(new URL(today, page.url()).href);
    expect(await reopened.evaluate(() => Object.keys(sessionStorage)
      .some(key => key.startsWith("bookforest.submission-recovery:")))).toBe(false);
    const recent = reopened.getByRole("region", { name: "최근 글쓰기 접수", exact: true });
    await expect(recent.getByRole("link", { name: /1번째 접수/ })).toBeVisible();
    await expect(recent.locator("time")).toBeVisible();
    const deviceReceipt = reopened.getByRole("region", { name: "글쓰기 접수 확인", exact: true });
    await expect(deviceReceipt.getByRole("button", { name: "접수 결과 확인", exact: true })).toHaveCount(0);
    await deviceReceipt.getByText("개인 기기 암호화 초안 보관", { exact: true }).click();
    await deviceReceipt.getByLabel("본인만 사용하는 개인 기기입니다", { exact: true }).check();
    await deviceReceipt.getByLabel("기기 보관 암호", { exact: true }).fill(passphrase);
    await deviceReceipt.getByRole("button", { name: "기기 초안 보관 열기", exact: true }).click();
    await expect(deviceReceipt.getByRole("button", { name: "접수 결과 확인", exact: true })).toBeVisible();
    await loseNextReply(reopened, "/api/submission-receipt", "GET", 503);
    await deviceReceipt.getByRole("button", { name: "접수 결과 확인", exact: true }).click();
    await expect(deviceReceipt.getByText(/접수 결과를 읽지 못했어요/)).toBeVisible();
    await deviceReceipt.getByRole("button", { name: "접수 결과 확인", exact: true }).click();
    await expect(deviceReceipt.getByText(/1번째 글의 접수를 확인했어요/)).toBeVisible();
    await expect(page.getByText(/1번째 글의 접수를 확인했어요/)).toBeVisible();
    await expect(page.getByRole("button", { name: "접수 결과 확인", exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => Object.keys(sessionStorage)
      .some(key => key.startsWith("bookforest.submission-recovery:")))).toBe(false);
    await deviceReceipt.getByRole("link", { name: "확인한 제출 보기", exact: true }).click();
    await expect(reopened.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(reopened.getByText(text, { exact: true })).toBeVisible();
    await reopened.getByRole("link", { name: "오늘 할 일로 돌아가기", exact: true }).click();
    const selectedToday = new URL(today + "&todayPage=1", page.url()).href;
    await expect(reopened).toHaveURL(selectedToday);
    reopenedErrors();
  } finally {
    await reopened.close();
  }
  await page.getByRole("link", { name: "오늘 할 일로 돌아가기", exact: true }).click();
  await expect(page).toHaveURL(new URL(today, page.url()).href);
  runtimeCheck.phase("student-today-exact-receipt");
  await expect(page.getByText(/1번째 글 접수.*선생님 확인 대기/)).toBeVisible();

  if (process.env.GITHUB_ACTIONS === "true") {
    if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(fixture.url)) throw Error("LOCAL_TEST_PROJECT_REQUIRED");
    runtimeCheck.phase("student-recover-only-failed-missions");
    const changeAccess = (sql: string) => execFileSync("docker", [
      "exec", "-i", "supabase_db_bookforest", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q",
    ], { input: sql, stdio: ["pipe", "pipe", "pipe"] });
    const functionName = "public.workspace_page(text,uuid,integer,uuid,text,integer)";
    try {
      changeAccess("revoke execute on function " + functionName + " from authenticated");
      await page.goto(today + "&todayPage=1");
      await expect(page.getByText("오늘의 미션을 불러오지 못했어요.", { exact: true })).toBeVisible();
      await expect(page.getByRole("region", { name: "최근 글쓰기 접수", exact: true })
        .getByRole("link", { name: /1번째 접수/ })).toBeVisible();
      await expect(page.getByRole("link", { name: /책 읽고 기록하기/ })).toBeVisible();
    } finally {
      changeAccess("grant execute on function " + functionName + " to authenticated");
    }
    const beforeRetry = page.url();
    await page.getByRole("button", { name: "미션 다시 불러오기", exact: true }).click();
    await expect(page.getByText(/1번째 글 접수.*선생님 확인 대기/)).toBeVisible();
    await expect(page).toHaveURL(beforeRetry);
  }
  await page.goto("/hub?tab=today&classroom=");
  await expect(page.getByText(/1번째 글 접수.*선생님 확인 대기/)).toBeVisible();
});

test("filters the teacher queue and saves selected search records across pages", async ({ page, runtimeCheck }, info) => {
  const { classroom, filterRecord, reviewRecords } = fixture.navigation;
  const teacher = fixture.accounts[1];
  const review = "/hub?tab=review&classroom=" + classroom;
  runtimeCheck.phase("teacher-filter-review-queue");
  await page.goto(review);
  await enter(page, teacher.email, teacher.password);
  const list = page.getByRole("region", { name: "검토할 기록" });
  await expect(list.getByRole("button", { name: new RegExp(filterRecord.title) })).toBeVisible();
  await page.getByText("검토 목록 필터", { exact: true }).click();
  await page.getByLabel("학생 이름", { exact: true }).fill(filterRecord.student);
  await page.getByLabel("미션 제목", { exact: true }).fill(filterRecord.mission);
  await page.getByRole("combobox", { name: "검토 대기 기간", exact: true }).selectOption("7");
  await page.getByRole("combobox", { name: "제출 구분", exact: true }).selectOption("revision");
  await page.getByRole("button", { name: "검토 목록 좁히기", exact: true }).click();
  await expect(page).toHaveURL(/reviewVersion=revision/);
  await expect(list.getByRole("button", { name: new RegExp(filterRecord.title) })).toBeVisible();
  await expect(list.getByRole("button", { name: new RegExp(reviewRecords[0].title) })).toHaveCount(0);
  await expect(page.getByText("검토 목록 필터 · 1건", { exact: true })).toBeVisible();
  const hiddenBody = "검토 필터용 합성 글입니다.";
  expect(await page.content()).not.toContain(hiddenBody);
  await loseNextReply(page, "/api/record-detail", "GET", 503);
  await list.getByRole("button", { name: new RegExp(filterRecord.title) }).click();
  await expect(page.getByRole("heading", { name: new RegExp(filterRecord.title) })).toBeVisible();
  const checked = page.getByRole("checkbox", { name: "이 기록을 읽고 확인했어요", exact: true });
  await expect(page.getByRole("button", { name: "본문 다시 읽기", exact: true })).toBeVisible();
  expect(await page.evaluate(() => performance.getEntriesByName("fixture-lost-reply:/api/record-detail").length)).toBe(1);
  await expect(checked).toBeDisabled();
  await page.getByRole("button", { name: "본문 다시 읽기", exact: true }).click();
  await expect(page.getByText(hiddenBody, { exact: true })).toBeVisible();
  await expect(checked).toBeEnabled();

  runtimeCheck.phase("teacher-open-exact-search-version");
  const writing = new URLSearchParams({ tab: "search", classroom, kind: "writing", q: hiddenBody });
  await page.goto("/hub?" + writing);
  const cards = page.locator("article.search-record");
  const older = cards.filter({ has: page.getByRole("heading", { name: "CI 먼저 제출한 글", exact: true }) });
  await older.getByRole("link", { name: /이 제출판·피드백 열기/ }).click();
  await expect(page.getByRole("heading", { name: "CI 먼저 제출한 글", exact: true })).toBeVisible();
  await expect(page.getByText("첫 제출판에 남긴 합성 피드백입니다.", { exact: true })).toBeVisible();
  await expect(checked).toHaveCount(0);
  await page.getByRole("link", { name: "검색 결과로 돌아가기", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "검색어", exact: true })).toHaveValue(hiddenBody);
  await expect(older).toBeFocused();
  expect(new URL(page.url()).searchParams.get("classroom")).toBe(classroom);
  await cards.filter({ has: page.getByRole("heading", { name: filterRecord.title, exact: true }) })
    .getByRole("link", { name: /이 제출판·피드백 열기/ }).click();
  await expect(page.getByRole("heading", { name: new RegExp(filterRecord.title) })).toBeVisible();
  await expect(checked).toBeEnabled();

  runtimeCheck.phase("teacher-search-summary-and-detail");
  const search = new URLSearchParams({
    tab: "search", kind: "reading", classroom: fixture.classroom, q: "CI 페이지 채움",
  });
  await page.goto("/hub?" + search);
  await expect(cards).toHaveCount(25);
  const first = cards.first();
  const firstTitle = await first.getByRole("heading", { level: 3 }).innerText();
  const marker = "CI 목록에서 제외하는 긴 본문";
  expect((await page.content()).includes(marker)).toBe(false);
  const otherClass = new URLSearchParams({ id: fixture.olderExportId, kind: "reading", classroom });
  const deniedDetail = await page.request.get("/api/record-detail?" + otherClass, {
    headers: { "x-bookforest-actor": teacher.id },
  });
  expect(deniedDetail.status()).toBe(404);
  await first.getByText("기록 펼쳐 읽기", { exact: true }).click();
  await expect(first.locator(".submission-body").first()).toContainText(marker);
  await first.getByText("기록 펼쳐 읽기", { exact: true }).click();
  await expect(first.locator(".submission-body")).toHaveCount(0);
  await first.getByRole("checkbox", { name: firstTitle + " 내보내기 선택", exact: true }).check();
  await expect(page.getByText("선택한 검색 기록 1건", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "다음 결과", exact: true }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByText(/전체 75건 · 2페이지/)).toBeVisible();
  const second = cards.first();
  const secondTitle = await second.getByRole("heading", { level: 3 }).innerText();
  expect(secondTitle).not.toBe(firstTitle);
  const readingCard = page.getByRole("article", { name: secondTitle, exact: true });
  await expect(readingCard.getByText(/읽은 날 2023년 3월 1일.*기록한 날 2023년 3월 2일/)).toBeVisible();
  await readingCard.getByRole("link", { name: /이 기록 열기/ }).click();
  await expect(page).toHaveURL(/\/records\//);
  const readingDetail = page.locator("article.search-record").filter({
    has: page.getByRole("heading", { level: 1, name: secondTitle, exact: true }),
  });
  await expect(readingDetail.getByText(/읽은 날 2023년 3월 1일.*기록한 날 2023년 3월 2일/)).toBeVisible();
  await expect(readingDetail.getByText("독서 기록 · 읽는 중", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "검색 결과로 돌아가기", exact: true }).click();
  await expect(page).toHaveURL(/page=2.*focusRecord=/);
  await expect(readingCard).toBeFocused();
  await second.getByRole("checkbox", { name: secondTitle + " 내보내기 선택", exact: true }).check();
  await expect(page.getByText("선택한 검색 기록 2건", { exact: true })).toBeVisible();

  runtimeCheck.phase("restore-search-selection-and-remove-a-record-from-another-page");
  await page.evaluate(({ owner, classroom }) => {
    const key = `bookforest:search-selection:${owner}:${classroom}`;
    const saved = JSON.parse(sessionStorage.getItem(key)!);
    saved.ids.push(crypto.randomUUID());
    sessionStorage.setItem(key, JSON.stringify(saved));
  }, { owner: teacher.id, classroom: fixture.classroom });
  await page.reload();
  await expect(page.getByText(/현재 내보낼 수 없는 기록 1건/)).toBeVisible();
  await expect(page.getByText("선택한 검색 기록 2건", { exact: true })).toBeVisible();
  await page.getByText("선택 목록 · 독서 기록", { exact: true }).click();
  await page.getByRole("button", { name: firstTitle + " 선택 해제", exact: true }).click();
  await expect(page.getByText("선택한 검색 기록 1건", { exact: true })).toBeVisible();

  runtimeCheck.phase("teacher-export-search-selection");
  const savingCSV = page.waitForEvent("download");
  await page.getByRole("button", { name: "선택 기록 CSV 저장", exact: true }).click();
  const csv = await savingCSV;
  expect(csv.suggestedFilename()).toMatch(/\.csv$/);
  const lines = fs.readFileSync((await csv.path())!, "utf8").split("\r\n");
  expect(lines[1]).toContain(secondTitle);
  expect(lines[1]).toContain(marker);
  expect(lines).toHaveLength(2);
  if (info.project.name === "chromium") {
    const savingWord = page.waitForEvent("download");
    await page.getByRole("button", { name: "선택 기록 Word 저장", exact: true }).click();
    const word = await savingWord;
    const docx = await JSZip.loadAsync(fs.readFileSync((await word.path())!));
    const xml = await docx.file("word/document.xml")!.async("text");
    expect(xml).not.toContain(firstTitle + "<");
    expect(xml).toContain(secondTitle);
  }
  runtimeCheck.phase("teacher-filters-recording-date-and-confirmation");
  await page.getByLabel("기록 종류", { exact: true }).selectOption("reading");
  await page.getByLabel("검색어", { exact: true }).fill("CI 다음 페이지 기록");
  await page.getByLabel("독서 날짜 기준", { exact: true }).selectOption("created");
  await page.getByLabel("시작 날짜", { exact: true }).fill("2023-01-02");
  await page.getByLabel("끝 날짜", { exact: true }).fill("2023-01-02");
  await page.getByRole("button", { name: "기록 찾기", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("dateBasis") === "created");
  const backdated = page.locator("article.search-record").filter({ hasText: "CI 다음 페이지 기록" });
  await expect(backdated.getByText(/읽은 날 2023년 1월 1일.*기록한 날 2023년 1월 2일/)).toBeVisible();
  await page.getByLabel("교사 확인 상태", { exact: true }).selectOption("pending");
  await page.getByRole("button", { name: "기록 찾기", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("review") === "pending");
  await expect(backdated).toHaveCount(0);
  runtimeCheck.phase("teacher-carries-search-filters-to-another-class");
  const scoped = new URL(page.url());
  scoped.searchParams.set("student", fixture.mobile.id);
  scoped.searchParams.set("page", "2");
  await page.goto(scoped.toString());
  await page.getByRole("combobox", { name: "지금 보고 있는 학급", exact: true }).selectOption(classroom);
  await expect(page).toHaveURL(url => url.searchParams.get("classroom") === classroom && !url.searchParams.has("page"));
  const switched = new URL(page.url()).searchParams;
  expect(switched.get("dateBasis")).toBe("created");
  expect(switched.get("review")).toBe("pending");
  expect(switched.get("q")).toBe("CI 다음 페이지 기록");
  expect(switched.has("student")).toBe(false);
  await expect(page.getByLabel("독서 날짜 기준", { exact: true })).toHaveValue("created");
  await expect(page.getByLabel("교사 확인 상태", { exact: true })).toHaveValue("pending");
});

test("teacher reopens the review receipt after a committed response is lost", async ({ page, runtimeCheck }, info) => {
  const { classroom, reviewReceiptRecords } = fixture.navigation;
  const teacher = fixture.accounts[1], title = reviewReceiptRecords[info.project.name];
  const path = "/hub?tab=review&classroom=" + classroom;
  runtimeCheck.phase("teacher-read-and-review");
  await page.goto(path);
  await enter(page, teacher.email, teacher.password);
  await page.getByRole("region", { name: "검토할 기록" }).getByRole("button", { name: new RegExp(title) }).click();
  const checked = page.getByRole("checkbox", { name: "이 기록을 읽고 확인했어요", exact: true });
  await expect(checked).toBeEnabled();
  await checked.check();
  const feedback = "연결이 끊겨도 확인할 수 있는 합성 피드백입니다.";
  await page.getByRole("textbox", { name: /피드백/ }).fill(feedback);
  await page.evaluate(() => {
    const normal = window.fetch;
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request?.url ?? String(input), location.origin);
      const action = new Headers(init?.headers ?? request?.headers).has("next-action");
      if (url.origin !== location.origin || url.pathname !== "/hub" || !action)
        return normal(input, init);
      window.fetch = normal;
      const response = await normal(input, init);
      await response.text();
      performance.mark("fixture-lost-review-reply");
      throw Error("CI review response lost");
    };
  });
  await page.getByRole("button", { name: "이 글 확인 완료", exact: true }).click();
  await expect(page.getByText(/저장 결과를 확인하지 못했어요/)).toBeVisible();
  expect(await page.evaluate(() => performance.getEntriesByName("fixture-lost-review-reply").length)).toBe(1);
  const stored = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("bookforest.review-receipt:"))
    .map(key => JSON.parse(localStorage.getItem(key)!)));
  expect(stored).toEqual([{ count: 1, savedAt: expect.any(Number) }]);

  runtimeCheck.phase("teacher-checks-server-receipt-in-a-new-tab");
  const reopened = await page.context().newPage();
  const errors = watchBrowserErrors(reopened);
  await errors.ready;
  try {
    await reopened.goto(new URL(path, page.url()).href);
    const result = reopened.getByRole("region", { name: "검토 저장 결과 확인", exact: true });
    await result.getByRole("button", { name: "저장 결과 확인", exact: true }).click();
    await expect(result.getByText(/1건의 검토가 서버에 저장됐어요/)).toBeVisible();
    await expect(result.getByText(/현재 검토 대기/)).toBeVisible();
    await expect(reopened.getByRole("region", { name: "검토할 기록" }).getByRole("button", { name: new RegExp(title) })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "검토 저장 결과 확인", exact: true })
      .getByRole("button", { name: "저장 결과 확인", exact: true })).toHaveCount(0);
    errors();
  } finally {
    await reopened.close();
  }
});

test("quick reading needs an explicit classroom and invalid search keeps it", async ({ page, runtimeCheck }) => {
  const { classroom, student } = fixture.workshop;
  runtimeCheck.phase("open-all-classrooms");
  await page.goto("/hub?tab=today&classroom=");
  await enter(page, student.loginId, student.password);
  const choice = page.getByRole("combobox", { name: "간편 독서 기록을 남길 학급", exact: true });
  await expect(choice).toHaveValue("");
  await expect(page.getByLabel("오늘의 간편 독서 기록", { exact: true })).toHaveCount(0);
  runtimeCheck.phase("choose-quick-reading-class");
  await choice.selectOption(classroom);
  await page.getByRole("button", { name: "이 학급의 독서 기록 열기", exact: true }).click();
  await expect(page.getByLabel("오늘의 간편 독서 기록", { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("classroom")).toBe(classroom);
  runtimeCheck.phase("open-reading-editor");
  await page.getByRole("navigation", { name: "교실 바로가기" }).getByRole("link", { name: "나의 책장", exact: true }).click();
  const openEditor = page.getByRole("button", { name: "독서 기록 쓰기", exact: true });
  await expect(openEditor).toBeVisible();
  await page.getByRole("combobox", { name: "지금 보고 있는 학급", exact: true }).selectOption("");
  await expect(page.getByRole("combobox", { name: "간편 독서 기록을 남길 학급", exact: true })).toBeVisible();
  await openEditor.click();
  const bookClass = page.getByRole("combobox", { name: "독서 기록을 저장할 학급", exact: true });
  const title = page.getByLabel("책 제목", { exact: true });
  await expect(bookClass).toHaveValue("");
  await expect(title).toBeDisabled();
  await bookClass.selectOption(classroom);
  await expect(title).toBeEnabled();
  runtimeCheck.phase("open-invalid-search");
  const filters = new URLSearchParams({
    tab: "search", classroom, kind: "reading", q: "숲속",
    from: "2026-11-30", to: "2026-11-29", status: "completed",
  });
  await page.goto("/hub?" + filters);
  await expect(page.getByText(/검색 조건을 확인해 주세요/)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "지금 보고 있는 학급", exact: true })).toHaveValue(classroom);
  const end = page.getByLabel("끝 날짜", { exact: true });
  await expect(end).toHaveAttribute("aria-invalid", "true");
  await expect(end).toHaveAccessibleDescription(/시작 날짜/);
  await expect(page.getByLabel("시작 날짜", { exact: true })).toHaveValue("2026-11-30");
  await expect(end).toHaveValue("2026-11-29");
  await expect(page.getByLabel("검색어", { exact: true })).toHaveValue("숲속");
  await expect(page.getByLabel("기록 종류", { exact: true })).toHaveValue("reading");
  await expect(page.getByLabel("상태", { exact: true })).toHaveValue("completed");
  await end.fill("2026-11-30");
  await page.getByRole("button", { name: "기록 찾기", exact: true }).click();
  await expect(page.getByText(/전체 \d+건 ·/)).toBeVisible();
  await expect(end).not.toHaveAttribute("aria-invalid", "true");
});

test("teacher roster search keeps the class-wide readiness summary and class links", async ({ page, runtimeCheck }) => {
  const { classroom } = fixture.navigation;
  const teacher = fixture.accounts[1];
  runtimeCheck.phase("open-class-readiness");
  await page.goto("/operations?classroom=" + classroom);
  const passwordLogin = page.locator("details.login-password-option");
  await passwordLogin.getByText("이메일과 비밀번호로 로그인", { exact: true }).click();
  await passwordLogin.getByLabel("선생님 이메일", { exact: true }).fill(teacher.email);
  await passwordLogin.getByLabel("비밀번호", { exact: true }).fill(teacher.password);
  await passwordLogin.getByRole("button", { name: "비밀번호로 로그인", exact: true }).click();
  const readiness = page.locator('dl[aria-label="학급 전체 참여 준비"]');
  await expect(readiness).toContainText(/학급 전체\s*[1-9]\d*명/);
  const counts = readiness.locator("dd");
  const summary = await counts.allTextContents();
  const search = page.getByRole("textbox", { name: "학생 별칭·아이디 검색", exact: true });
  const noMatch = "CI 검색 결과가 없는 준비 현황";
  await search.fill(noMatch);
  runtimeCheck.phase("search-without-altering-readiness");
  await page.getByRole("button", { name: "학생 찾기", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("q") === noMatch);
  await expect(page.locator("#student-roster tbody tr")).toHaveCount(0);
  await expect(counts).toHaveText(summary);
  await expect(page.getByRole("link", { name: "다음: 독서미션 배정", exact: true }))
    .toHaveAttribute("href", "/app?view=classes&classroom=" + classroom);
  await expect(page.getByRole("link", { name: "학급 보상·상점 준비", exact: true }))
    .toHaveAttribute("href", "/hub?tab=economy&classroom=" + classroom);
  runtimeCheck.phase("filter-pending-for-the-selected-class");
  await page.getByRole("link", { name: "참여 준비 대기 학생 보기", exact: true }).click();
  await expect(page).toHaveURL((url) =>
    url.searchParams.get("classroom") === classroom && url.searchParams.get("rosterStatus") === "pending");
  await expect(page.getByRole("link", { name: "전체 학생 보기", exact: true })).toBeVisible();
  await expect(counts).toHaveText(summary);
});

test("teacher keeps representative writing and restores the report draft after checking evidence", async ({ page, runtimeCheck }, info) => {
  const { classroom, student } = fixture.reportSelection;
  const teacher = fixture.accounts[1];
  const from = "2026-01-01";
  const until = info.project.name === "chromium" ? "2026-02-01"
    : info.project.name === "webkit-mobile" ? "2026-03-01" : "2026-04-01";
  const q = "대표 작품";
  const query = new URLSearchParams({ classroom, student, from, until, q });
  runtimeCheck.phase("choose-report-work-across-pages");
  await page.goto("/reports?" + query);
  await enter(page, teacher.email, teacher.password);
  const composer = page.locator("#report-composer");
  const choices = composer.getByRole("group", { name: "대표 작품 선택 · 최대 3편", exact: true });
  const selected = choices.getByRole("list", { name: "선택한 대표 작품", exact: true });
  const firstWork = choices.getByRole("checkbox", { name: /CI 보고서 작품 21 ·/ });
  await expect(choices).toHaveAttribute("aria-busy", "false");
  await expect(firstWork).toBeEnabled();
  await firstWork.check();
  await expect(selected).toContainText("CI 보고서 작품 21");
  await choices.getByRole("button", { name: "다음 작품", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("worksPage") === "2");
  await expect(selected).toContainText("CI 보고서 작품 21");
  await choices.getByRole("checkbox", { name: /CI 보고서 작품 1 ·/ }).check();
  await expect(choices.getByText("대표 작품 2편 선택", { exact: true })).toBeVisible();
  await choices.getByRole("button", { name: "이전 작품", exact: true }).click();
  await expect(firstWork).toBeChecked();
  await expect(selected).toContainText("CI 보고서 작품 1 ·");
  await choices.getByRole("button", { name: "다음 작품", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("worksPage") === "2");

  runtimeCheck.phase("check-original-writing-and-return-to-report-draft");
  const note = "발표 전에 원기록을 다시 확인했어요.";
  const teacherObservation = page.getByRole("textbox", { name: "선생님의 관찰과 응원" });
  await teacherObservation.fill(note);
  await page.getByRole("button", { name: "독서·글쓰기·수업 활동의 원기록 확인" }).click();
  await expect(page).toHaveURL(url => url.pathname === "/classroom" && url.hash === "#evidence" &&
    url.searchParams.get("classroom") === classroom && url.searchParams.get("student") === student);
  await expect(page.getByLabel("근거를 살펴볼 학생")).toHaveValue(student);
  await expect(page.getByLabel("성장 근거 시작일")).toHaveValue(from);
  await expect(page.getByLabel("성장 근거 종료일")).toHaveValue(until);
  await page.getByRole("button", { name: "독서·글쓰기·수업 활동 근거 불러오기" }).click();
  await expect(page.getByText("CI 보고서 작품 21 · 1번째 글", { exact: true })).toBeVisible();
  await page.getByLabel("성장 근거 시작일").fill("2026-01-02");
  await page.getByRole("link", { name: "성장 보고서 초안으로 돌아가기" }).click();
  await expect(page).toHaveURL(url => url.pathname === "/reports" && url.hash === "#report-composer" &&
    url.searchParams.get("classroom") === classroom && url.searchParams.get("student") === student &&
    url.searchParams.get("from") === from && url.searchParams.get("until") === until &&
    url.searchParams.get("worksPage") === "2" && url.searchParams.get("q") === q);
  await expect(page.getByLabel("학생 이름·아이디 찾기", { exact: true })).toHaveValue(q);
  await page.getByRole("button", { name: "교사 초안 불러오기", exact: true }).click();
  await expect(teacherObservation).toHaveValue(note);
  await expect(selected).toContainText("CI 보고서 작품 21");
  await expect(selected).toContainText("CI 보고서 작품 1 ·");
});

test("joint reviewer finds a permitted student and filters saved reports independently", async ({ page, runtimeCheck }) => {
  const { classroom, student, reviewer } = fixture.reportSelection;
  runtimeCheck.phase("search-delegated-report-students");
  await page.goto("/reports?classroom=" + classroom);
  await enter(page, reviewer.email, reviewer.password);
  const learnerSearch = page.getByLabel("학생 이름 찾기", { exact: true });
  const learner = page.getByRole("combobox", { name: "보고서 학생", exact: true });
  const archive = page.locator("#report-archive");
  const archivePages = archive.getByRole("navigation", { name: "저장한 보고서 페이지" });
  await expect(archive.getByText("활동 기간 · 학급 전체 기간", { exact: true })).toBeVisible();
  await learnerSearch.fill("대표 작품");
  await page.getByRole("button", { name: "학급·명단 확인", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("q") === "대표 작품");
  await expect(learner.locator("option:disabled", { hasText: /동의 확인 대기/ })).toHaveCount(1);
  await expect(page.getByText("현재 명단 2명 / 검색 결과 2명", { exact: true })).toBeVisible();
  await learner.selectOption(student);
  await page.getByLabel("시작일 · 비우면 전체 기간", { exact: true }).fill("2026-03-01");
  await page.getByLabel("종료일", { exact: true }).fill("2026-03-31");
  await page.getByRole("button", { name: "성장 기록 불러오기", exact: true }).click();
  await expect(page.locator("#report-composer")).toBeVisible();

  runtimeCheck.phase("filter-saved-covered-period-and-state");
  await archive.getByLabel("보관함 활동 시작일", { exact: true }).fill("2026-01-01");
  await archive.getByLabel("보관함 활동 종료일", { exact: true }).fill("2026-01-31");
  await archive.getByRole("combobox", { name: "보관함 공개 상태", exact: true }).selectOption("reviewed");
  await archive.getByRole("button", { name: "보관함 검색", exact: true }).click();
  await expect(archivePages).toContainText("11건 · 1페이지");
  await expect(archive.getByRole("heading", { name: /CI 3월 검토|CI 1월 초안|CI 1월 공개 취소|CI 학급 전체 기간/ })).toHaveCount(0);
  await expect(archive.getByText("활동 기간 · 2026-01-01 ~ 2026-01-31", { exact: true })).toHaveCount(10);
  await archivePages.getByRole("link", { name: "다음 보고서", exact: true }).click();
  await expect(archivePages).toContainText("11건 · 2페이지");
  await expect(archive.getByRole("heading", { name: "CI 1월 검토 01 · 1판", exact: true })).toBeVisible();
  await expect(archive.getByText("활동 기간 · 2026-01-01 ~ 2026-01-31", { exact: true })).toHaveCount(1);
  await expect(learnerSearch).toHaveValue("대표 작품");
  await expect(learner).toHaveValue(student);
  await expect(page.getByLabel("시작일 · 비우면 전체 기간", { exact: true })).toHaveValue("2026-03-01");

  await archive.getByRole("combobox", { name: "보관함 공개 상태", exact: true }).selectOption("withdrawn");
  await archive.getByRole("button", { name: "보관함 검색", exact: true }).click();
  await expect(archivePages).toContainText("1건 · 1페이지");
  await expect(archive.getByRole("heading", { name: "CI 1월 공개 취소 · 14판", exact: true })).toBeVisible();
});
