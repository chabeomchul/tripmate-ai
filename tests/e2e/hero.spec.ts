// 첫 화면 배경. SVG 안의 애니메이션이라 요소로 확인할 수 없어 화면을 두 번 찍어 비교한다.
import type { Page } from "@playwright/test";
import { expect, openHome, test } from "./common";

const sea = (page: Page) => page.getByRole("img", { name: /제주 해안/ });

/** 제목과 입력칸에 가리지 않는 배경 일부를 2초 간격으로 찍어 같은지 본다. */
async function moves(page: Page) {
  await openHome(page);
  await expect(sea(page)).toBeVisible();
  const width = page.viewportSize()!.width;
  const clip = { x: 0, y: 330, width, height: 60 };
  await page.waitForTimeout(500);
  const before = await page.screenshot({ clip });
  await page.waitForTimeout(2000);
  return !before.equals(await page.screenshot({ clip }));
}

test("배경이 움직인다", async ({ page }) => {
  expect(await moves(page)).toBe(true);
});

test("움직임 줄이기를 켜면 배경이 멈춘다", async ({
  playwright,
  channel,
  baseURL,
  viewport,
}) => {
  // emulateMedia는 img로 불러온 SVG 안에 닿지 않아, 운영체제에서 켠 것과 같은 브라우저 옵션을 쓴다.
  const browser = await playwright.chromium.launch({
    channel,
    args: ["--force-prefers-reduced-motion"],
  });
  const page = await browser.newPage({ baseURL, viewport });
  expect(await moves(page)).toBe(false);
  await browser.close();
});
