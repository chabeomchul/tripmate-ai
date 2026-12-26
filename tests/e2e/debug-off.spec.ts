// 개발자 모드를 끈 별도 Mock 서버(3101). (TC22)
import { expect, generate, noHorizontalScroll, test } from "./common";

test.skip(!!process.env.E2E_BASE_URL, "설정이 직접 띄운 서버에서만 실행");
test.use({ baseURL: "http://localhost:3101", serverDebug: false });

test("debug off: 개발자 화면과 내부 정보를 보여 주지 않는다", async ({
  page,
}) => {
  const trip = await generate(page);
  expect(trip.context).toEqual([]);
  expect(trip.executionLogs).toEqual([]);
  expect(trip.search.raw).toEqual([]);
  await expect(page.getByRole("link", { name: "개발자 모드" })).toHaveCount(0);
  await noHorizontalScroll(page);
  await page.goto("/developer");
  await expect(
    page.getByRole("heading", { name: "이 화면은 사용할 수 없습니다" }),
  ).toBeVisible();
  expect((await page.request.get("/api/knowledge")).status()).toBe(403);
});
