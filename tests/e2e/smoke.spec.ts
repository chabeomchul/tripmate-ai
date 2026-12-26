// UI 셀렉터에 의존하지 않는 스모크 테스트: 첫 화면과 HTTP API 흐름만 확인한다.
import { test, expect } from "@playwright/test";
import { family } from "../helpers";

test("첫 화면이 오류 없이 열린다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page.locator("body")).not.toBeEmpty();
  expect(errors).toEqual([]);
});

test("Mock 서버에서 세션 → NDJSON 생성", async ({ request }) => {
  const config = await (await request.get("/api/config")).json();
  // 실제 API 서버에 실수로 과금 요청을 보내지 않는다.
  test.skip(!config.mock, "Mock 서버에서만 실행");
  const res = await request.post("/api/travel/generate", { data: family() });
  expect(res.headers()["content-type"]).toContain("ndjson");
  const lines = (await res.text()).trim().split("\n");
  expect(JSON.parse(lines.at(-1)!).type).toBe("result");
});
