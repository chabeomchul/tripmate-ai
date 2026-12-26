// 서버 오류·연결 끊김의 안내와 재시도. 응답만 page.route로 바꿔 재현한다. (TC11·21)
import type { Page, Route } from "@playwright/test";
import {
  chatBox,
  expect,
  fillDemo,
  form,
  generate,
  names,
  noHorizontalScroll,
  resultHeading,
  send,
  test,
} from "./common";

// 주입한 HTTP 오류·연결 실패는 브라우저가 콘솔에 남긴다.
test.use({ allowConsole: [/^Failed to load resource/] });

const GENERATE = "**/api/travel/generate";
const ndjson = (lines: object[]) => ({
  status: 200,
  contentType: "application/x-ndjson; charset=utf-8",
  body: lines.map((l) => JSON.stringify(l) + "\n").join(""),
});
const running = {
  type: "log",
  log: {
    runId: "11111111-1111-4111-8111-111111111111",
    nodeExecutionId: "injected-1",
    nodeName: "parseRequest",
    status: "running",
    startedAt: new Date().toISOString(),
    retryCount: 0,
  },
};

/** 한 번 실패시킨 뒤 '다시 시도'가 실제 서버에서 성공하는지 확인한다. */
async function failThenRetry(
  page: Page,
  fake: (route: Route) => Promise<void>,
  message: string,
) {
  await fillDemo(page, 800000);
  await page.route(GENERATE, fake, { times: 1 });
  await form(page).getByRole("button", { name: "일정 만들기" }).click();
  const progress = page.getByRole("region", { name: "일정 생성 진행 상황" });
  await expect(progress).toContainText("작업을 끝내지 못했습니다");
  await expect(progress).toContainText(message);
  await expect(resultHeading(page)).toHaveCount(0);
  await noHorizontalScroll(page);
  const retried = page.waitForRequest(GENERATE);
  await progress.getByRole("button", { name: "다시 시도" }).click();
  await retried;
  await expect(resultHeading(page)).toBeVisible();
  await expect(progress).toHaveCount(0);
}

test("생성 중 서버 오류(500) 안내와 재시도", async ({ page }) => {
  await failThenRetry(
    page,
    (route) =>
      route.fulfill({ status: 500, json: { error: "주입한 서버 오류" } }),
    "주입한 서버 오류",
  );
});

test("스트림의 error 이벤트 안내와 재시도", async ({ page }) => {
  await failThenRetry(
    page,
    (route) =>
      route.fulfill(
        ndjson([running, { type: "error", error: "주입한 실행 오류" }]),
      ),
    "주입한 실행 오류",
  );
});

test("네트워크 실패 안내와 재시도", async ({ page }) => {
  await failThenRetry(
    page,
    (route) => route.abort("failed"),
    "서버에 연결하지 못했습니다",
  );
});

test("결과 전에 끊기고 서버 기록이 없으면 실패로 안내한다", async ({
  page,
}) => {
  await failThenRetry(
    page,
    (route) => route.fulfill(ndjson([running])),
    "서버에서 실행이 실패했습니다",
  );
});

test("결과만 유실되면 다시 보내지 않고 서버 결과를 찾아온다", async ({
  page,
}) => {
  await fillDemo(page, 800000);
  let sent = 0;
  await page.route(GENERATE, async (route) => {
    sent++;
    // 서버는 끝까지 실행하고, 브라우저에는 결과 줄을 뺀 응답만 준다.
    const response = await route.fetch();
    const lines = (await response.text()).trim().split("\n");
    await route.fulfill({
      response,
      body: lines.slice(0, -1).join("\n") + "\n",
    });
  });
  await form(page).getByRole("button", { name: "일정 만들기" }).click();
  await expect(resultHeading(page)).toBeVisible();
  expect(sent).toBe(1);
});

test("수정 중 서버 오류: 일정은 유지되고 다시 시도하면 반영된다", async ({
  page,
}) => {
  const before = await generate(page);
  await page.route(
    "**/api/chat",
    (route) =>
      route.fulfill({ status: 500, json: { error: "주입한 수정 오류" } }),
    { times: 1 },
  );
  await send(page, "둘째 날 일정을 실내 위주로 바꿔줘");
  // 넓은 화면은 채팅 안, 좁은 화면은 하단 막대가 오류를 보여 준다.
  const alert = page.getByRole("alert").filter({ hasText: "주입한 수정 오류" });
  await expect(alert).toHaveCount(1);
  await expect(alert).toBeVisible();
  for (const name of names(before, 1))
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
  await noHorizontalScroll(page);
  const done = page.waitForResponse((r) => r.url().endsWith("/api/chat"));
  await alert.getByRole("button", { name: "다시 시도" }).click();
  expect((await done).status()).toBe(200);
  await expect(alert).toHaveCount(0);
  await expect(chatBox(page).getByRole("log")).toContainText("요청을 반영해");
});

test("세션이 사라지면 같은 조건으로 새 일정을 권한다", async ({ page }) => {
  await generate(page);
  await page.route(
    "**/api/chat",
    (route) =>
      route.fulfill({
        status: 404,
        json: { error: "여행을 다시 생성하세요." },
      }),
    { times: 1 },
  );
  await send(page, "비용을 줄여 주세요");
  const alert = page.getByRole("alert").filter({ hasText: "세션이 만료되어" });
  await expect(alert).toBeVisible();
  const trip = page.waitForResponse((r) =>
    r.url().endsWith("/api/travel/generate"),
  );
  await alert
    .getByRole("button", { name: "같은 조건으로 새 일정 만들기" })
    .click();
  expect((await trip).status()).toBe(200);
  await expect(resultHeading(page)).toBeVisible();
});

test("실행 중에는 같은 요청을 다시 보낼 수 없다", async ({ page }) => {
  await fillDemo(page, 800000);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(GENERATE, async (route) => {
    await held;
    await route.continue();
  });
  await form(page).getByRole("button", { name: "일정 만들기" }).click();
  await expect(
    form(page).getByRole("button", { name: "일정을 만드는 중" }),
  ).toBeDisabled();
  release();
  await expect(resultHeading(page)).toBeVisible();
});
