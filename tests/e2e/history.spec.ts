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
} from "./common";

const menu = (page: Page) =>
  page.locator("summary").filter({ hasText: "지난 일정" });
const remove = (page: Page) =>
  page.getByRole("button", { name: /^일정 삭제:/ });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "이 일정을 삭제할까요?" });

test("저장 시각을 보이고, 수정한 일정은 한 줄로 묶는다", async ({ page }) => {
  await generate(page);
  const lock = page.getByRole("button", { name: /^고정:/ }).first();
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
