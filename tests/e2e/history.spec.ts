// 지난 일정: 저장 시각, 수정 기록 묶기, 키보드로 삭제, 보고 있던 일정 삭제.
import type { Page } from "@playwright/test";
import {
  expect,
  form,
  generate,
  noHorizontalScroll,
  openHome,
  resultHeading,
  test,
  tripFrom,
} from "./common";

const menu = (page: Page) =>
  page.locator("summary").filter({ hasText: "지난 일정" });
const remove = (page: Page) =>
  page.getByRole("button", { name: /^일정 삭제:/ });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "이 일정을 삭제할까요?" });

test("저장 시각을 보이고, 수정한 일정은 한 줄로 묶는다", async ({ page }) => {
  await generate(page);
  const lock = page.getByRole("button", { name: /^고정(?! 해제)/ }).first();
  await lock.click();
  await expect(
    page.getByRole("button", { name: /^고정 해제/ }).first(),
  ).toBeEnabled();
  await menu(page).click();
  await expect(remove(page)).toHaveCount(1);
  await expect(page.getByText(/ 저장, 수정 1회$/)).toBeVisible();
  await noHorizontalScroll(page);
});

test("키보드로 취소와 삭제를 하고, 보던 일정이 사라지면 안내한다", async ({
  page,
}) => {
  const trip = await generate(page);
  await menu(page).focus();
  await page.keyboard.press("Enter");
  await remove(page).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await noHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(menu(page)).toBeFocused();
  await expect(resultHeading(page)).toBeVisible();

  await remove(page).focus();
  await page.keyboard.press("Enter");
  await dialog(page).getByRole("button", { name: "삭제" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("보고 있던 일정을 삭제했습니다")).toBeVisible();
  await expect(resultHeading(page)).toHaveCount(0);
  await expect(menu(page)).toHaveCount(0);
  await expect(
    form(page).getByRole("button", { name: "일정 만들기" }),
  ).toBeEnabled();
  const gone = await page.request.get(`/api/travel/${trip.threadId}`);
  expect(gone.status()).toBe(404);
  // 새로 열어도 목록에 돌아오지 않는다.
  await openHome(page);
  await expect(menu(page)).toHaveCount(0);
});

test.describe("실행 중이라는 응답", () => {
  test.use({ allowConsole: [/409/] });
  test("삭제하지 못한 이유를 창에 보이고 일정을 지킨다", async ({ page }) => {
    await generate(page);
    // 다른 탭이 실행 중인 상황을 응답만 바꿔 확인한다.
    await page.route("**/api/travel/*", (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({ status: 409, json: { error: "실행 중" } })
        : route.fallback(),
    );
    await menu(page).click();
    await remove(page).click();
    await dialog(page).getByRole("button", { name: "삭제" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("끝난 뒤");
    await dialog(page).getByRole("button", { name: "취소" }).click();
    await expect(resultHeading(page)).toBeVisible();
    await expect(remove(page)).toHaveCount(1);
  });
});

test("저장 문제는 지난 일정이 없어도 모든 화면에 보인다", async ({ page }) => {
  let warnings = [
    `저장된 일정 파일을 읽지 못했습니다. 파일은 지우지 않았습니다: trips/${"a".repeat(32)}/${"b".repeat(32)}.json`,
  ];
  // 테스트 서버의 파일을 망가뜨리지 않고 응답에 안내만 더한다. 개발자 모드가 꺼진 화면도 함께 본다.
  await page.route("**/api/config", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: { ...body, debug: false, storageWarnings: warnings },
    });
  });
  const title = page.getByText("일정 저장에 문제가 있습니다");
  await openHome(page);
  await expect(menu(page)).toHaveCount(0);
  await expect(title).toBeVisible();
  await expect(page.getByText(warnings[0])).toBeVisible();
  await noHorizontalScroll(page);
  warnings = [];
  await page.getByRole("button", { name: "다시 확인" }).click();
  await expect(title).toHaveCount(0);
});

test("로그를 지운 오래된 실행은 실패나 대기로 보이지 않는다", async ({
  page,
}) => {
  await generate(page);
  // 일정마다 최근 3건의 로그만 남으므로 세 번 고치면 첫 실행의 로그가 지워진다.
  for (const name of [/^고정(?! 해제)/, /^고정 해제/, /^고정(?! 해제)/])
    await tripFrom(page, "travel/revise", () =>
      page.getByRole("article").first().getByRole("button", { name }).click(),
    );
  await page.getByRole("link", { name: "개발자 모드" }).click();
  await page.getByRole("tab", { name: "LangGraph 실행" }).click();
  const runs = page.getByLabel("실행 기록", { exact: true });
  const old = runs.locator("option", { hasText: "로그 없음" });
  await expect(old).toHaveCount(1);
  await runs.selectOption((await old.getAttribute("value"))!);
  const notice = page.getByText("오래된 실행이라 로그를 지웠습니다");
  await expect(notice).toBeVisible();
  await expect(page.getByText("아직 받은 실행 기록이 없습니다")).toHaveCount(0);
  await expect(page.getByText("실행 기록을 열지 못했습니다")).toHaveCount(0);
  await expect(page.locator(".react-flow")).toHaveCount(0);
  await noHorizontalScroll(page);
  // 최근 실행은 그대로 열린다.
  await runs.selectOption({ index: 1 });
  await expect(page.getByRole("heading", { name: "실행 순서" })).toBeVisible();
  await expect(notice).toHaveCount(0);
});
