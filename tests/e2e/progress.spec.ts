// 진행바. 실제 AI처럼 느린 실행을 가짜 이벤트와 앞당긴 시계로 재현한다.
import path from "node:path";
import { expect, form, noHorizontalScroll, openHome, test } from "./common";

type Stream = {
  send: (nodeName: string, status: string, retryCount?: number) => void;
  close: () => void;
};
declare global {
  interface Window {
    stream: Stream;
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.install();
  // page.route는 응답을 나눠 보낼 수 없어 브라우저 안에서 스트림을 만든다.
  await page.addInitScript(() => {
    const realFetch = window.fetch;
    window.fetch = async (input, init) => {
      if (!String(input).endsWith("/api/travel/generate"))
        return realFetch(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          window.stream = {
            send(nodeName, status, retryCount = 0) {
              const log = {
                runId: "11111111-1111-4111-8111-111111111111",
                nodeExecutionId: nodeName + retryCount,
                nodeName,
                status,
                startedAt: new Date().toISOString(),
                retryCount,
              };
              const line = JSON.stringify({ type: "log", log }) + "\n";
              controller.enqueue(new TextEncoder().encode(line));
            },
            close: () => controller.close(),
          };
        },
      });
      return new Response(body);
    };
  });
});

test("진행바: 초안 동안 차오르고, 재조정에 뒤로 가지 않고, 끊기면 멈춘다", async ({
  page,
}, info) => {
  await openHome(page);
  await form(page).getByRole("button", { name: "일정 만들기" }).click();
  const card = page.getByRole("region", { name: "일정 생성 진행 상황" });
  const bar = card.getByRole("progressbar", { name: "일정 생성 진행률" });
  await expect(bar).toHaveAttribute("aria-valuenow", "0");
  const now = async () => Number(await bar.getAttribute("aria-valuenow"));
  const run = (name: string, retryCount = 0) =>
    page.evaluate(
      ([n, r]) => {
        window.stream.send(n, "running", r);
        window.stream.send(n, "success", r);
      },
      [name, retryCount] as const,
    );

  for (const name of ["parseRequest", "retrievePlaces", "rankPlaces"])
    await run(name);
  await page.evaluate(() => window.stream.send("generateItinerary", "running"));
  await expect(card.getByRole("heading")).toContainText("날짜별로 장소를");
  await expect(bar).toHaveAttribute("aria-valuenow", "25");
  await page.clock.runFor(30_000);
  await expect.poll(now).toBeGreaterThanOrEqual(45);
  await expect(bar).toHaveAttribute("aria-valuetext", /^약 \d+%$/);
  await noHorizontalScroll(page);
  await page.screenshot({
    path: path.resolve(
      info.config.rootDir,
      "../../.work/shots",
      `${info.project.name}-progress.png`,
    ),
    animations: "disabled",
  });
  // 예상보다 훨씬 오래 걸려도 초안 단계의 끝을 넘지 않는다.
  await page.clock.runFor(200_000);
  await expect.poll(now).toBeGreaterThanOrEqual(80);
  expect(await now()).toBeLessThan(90);

  for (const name of [
    "generateItinerary",
    "buildSchedule",
    "calculateBudget",
    "validateItinerary",
  ])
    await run(name);
  await run("reviseItinerary", 1);
  await page.evaluate(() => window.stream.send("retrievePlaces", "running", 1));
  await expect(card.getByRole("heading")).toContainText("어울리는 장소를");
  await expect(bar).toHaveAttribute("aria-valuenow", "90");

  // 연결이 끊긴 뒤에는 서버가 아직 실행 중이라고 답해도 더 차오르지 않는다.
  await page.route("**/api/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), busy: true },
    });
  });
  await page.evaluate(() => window.stream.close());
  await expect(card).toContainText("연결이 끊겨");
  const fill = bar.locator("div");
  const width = await fill.getAttribute("style");
  await page.clock.runFor(60_000);
  await expect(card).toContainText("연결이 끊겨");
  expect(await fill.getAttribute("style")).toBe(width);

  // 실패로 끝나면 막대를 치운다.
  await card.getByRole("button", { name: /그만/ }).click();
  await expect(card).toContainText("작업을 끝내지 못했습니다");
  await expect(bar).toHaveCount(0);
  // 결과를 확인하던 마지막 요청이 남아 있을 수 있다.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
