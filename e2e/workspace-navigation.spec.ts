import fs from "node:fs";
import type { Page } from "@playwright/test";
import { test, expect } from "./checked-test";

const fixture = JSON.parse(fs.readFileSync("e2e/.runtime/fixtures.json", "utf8"));

async function enter(page: Page, id: string, password: string) {
  await page.getByLabel("학생 아이디 또는 선생님 이메일", { exact: true }).fill(id);
  await page.getByLabel("비밀번호", { exact: true }).fill(password);
  await page.getByRole("button", { name: "내 교실로 들어가기", exact: true }).click();
}

test("initial password setup returns to the original mission", async ({ page, runtimeCheck }, info) => {
  const { classroom, assignment, firstLogins } = fixture.navigation;
  const student = firstLogins[info.project.name];
  const mission = "/app/work/" + assignment + "?classroom=" + classroom;
  runtimeCheck.phase("open-direct-mission");
  await page.goto(mission);
  await expect(page).toHaveURL(/\/login\?/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(mission);
  runtimeCheck.phase("recover-failed-login-request");
  let failLogin = true;
  await page.route(url => url.pathname === "/login", async route => {
    if (!failLogin || route.request().method() !== "POST") return route.continue();
    failLogin = false;
    await route.fulfill({ status: 503, contentType: "text/plain", body: "CI connection interrupted" });
  });
  await enter(page, student.loginId, student.password);
  await expect(page.getByRole("alert").filter({ hasText: "로그인 응답을 확인하지 못했어요." })).toBeVisible();
  await expect(page.getByLabel("학생 아이디 또는 선생님 이메일", { exact: true })).toHaveValue(student.loginId);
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
