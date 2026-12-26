// 화면 E2E 공용 도우미: Mock 서버 확인, 콘솔 오류 감시, 시연 입력.
import { test as base, expect, type Page } from "@playwright/test";
import type { Trip } from "../../src/types";

type Options = {
  /** 접속한 서버에 기대하는 개발자 모드 설정 */
  serverDebug: boolean;
  /** 테스트가 일부러 만든 오류만 적는다. 그 밖의 콘솔 오류는 실패다. */
  allowConsole: RegExp[];
};

export const test = base.extend<Options & { guard: void }>({
  serverDebug: [true, { option: true }],
  allowConsole: [[], { option: true }],
  guard: [
    async ({ page, request, serverDebug, allowConsole }, use) => {
      // 실제 API 서버에 실수로 과금 요청을 보내지 않는다.
      const config = await (await request.get("/api/config")).json();
      expect(config.mock, "ENABLE_MOCK_MODE=true 서버가 필요합니다").toBe(true);
      expect(config.debug, "서버의 개발자 모드 설정").toBe(serverDebug);
      const errors: string[] = [];
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text());
      });
      page.on("pageerror", (e) => errors.push(e.message));
      await use();
      expect(
        errors.filter((e) => !allowConsole.some((ok) => ok.test(e))),
        "콘솔 오류",
      ).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export async function noHorizontalScroll(page: Page) {
  // 모바일은 내용이 넘치면 레이아웃 폭이 늘어나므로 설정한 화면 폭과 비교한다.
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width, "가로 스크롤").toBeLessThanOrEqual(page.viewportSize()!.width);
}

export const form = (page: Page) =>
  page.getByRole("form", { name: "여행 조건" });

export async function openHome(page: Page) {
  await page.goto("/");
  const f = form(page);
  // 설정을 불러온 뒤에야 기본 날짜가 채워지고 버튼이 켜진다.
  await expect(f.getByRole("button", { name: "일정 만들기" })).toBeEnabled();
  await expect(f.getByLabel("가는 날")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  return f;
}

/** 시연 조건: 성인 2, 어린이 1, 렌터카, 2박 3일(화면 기본 날짜), 자연경관·액티비티 */
export async function fillDemo(page: Page, budget: number) {
  const f = await openHome(page);
  await f.getByRole("textbox", { name: "총예산" }).fill(String(budget));
  await f.getByRole("button", { name: "어린이 늘리기" }).click();
  await f.getByText("맛집 탐방", { exact: true }).click();
  await f.getByText("액티비티", { exact: true }).click();
}

/** NDJSON 마지막 줄의 결과를 읽어 화면과 대조한다. */
export async function tripFrom(
  page: Page,
  path: string,
  action: () => Promise<void>,
) {
  const pending = page.waitForResponse((r) => r.url().endsWith("/api/" + path));
  await action();
  const lines = (await (await pending).text()).trim().split("\n");
  const last = JSON.parse(lines.at(-1)!) as { type: string; trip: Trip };
  expect(last.type).toBe("result");
  return last.trip;
}

export const submit = (page: Page) =>
  tripFrom(page, "travel/generate", () =>
    form(page).getByRole("button", { name: "일정 만들기" }).click(),
  );

export const resultHeading = (page: Page, days = 3) =>
  page.getByRole("heading", { name: `제주 ${days}일 일정` });

export async function generate(page: Page, budget = 800000) {
  await fillDemo(page, budget);
  const trip = await submit(page);
  await expect(resultHeading(page)).toBeVisible();
  return trip;
}

export const names = (t: Trip, day: number) =>
  t.itinerary[day - 1].visits.map((v) => v.place.name);

export const chatBox = (page: Page) =>
  page.getByRole("region", { name: "채팅으로 일정 바꾸기" });

export async function send(page: Page, message: string) {
  const chat = chatBox(page);
  await chat.getByRole("textbox", { name: "바꾸고 싶은 점" }).fill(message);
  await chat.getByRole("button", { name: "보내기" }).click();
}
