// 사람이 눈으로 확인할 주요 화면 캡처. .work/shots 에 저장한다.
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, generate, noHorizontalScroll, openHome, test } from "./common";

test("홈·일정 결과·RAG·LangGraph 캡처", async ({ page }, info) => {
  const shot = async (name: string, target: Page = page, fullPage = false) => {
    await noHorizontalScroll(target);
    await target.screenshot({
      path: path.resolve(
        info.config.rootDir,
        "../../.work/shots",
        `${info.project.name}-${name}.png`,
      ),
      fullPage,
      animations: "disabled",
    });
  };
  await openHome(page);
  await shot("home");
  await shot("home-full", page, true);

  await generate(page);
  await page
    .getByRole("heading", { name: "제주 3일 일정" })
    .scrollIntoViewIfNeeded();
  await page.evaluate(() =>
    document
      .getElementById("result-title")!
      .scrollIntoView({ behavior: "instant" }),
  );
  await shot("result");
  await shot("result-full", page, true);
  await page.getByRole("tab", { name: "2일차" }).click();
  await page
    .getByRole("tabpanel", { name: "2일차" })
    .getByText(/^여유 시간 /)
    .last()
    .evaluate((e) =>
      e.scrollIntoView({ block: "center", behavior: "instant" }),
    );
  await shot("spare");

  await page.getByRole("link", { name: "개발자 모드" }).click();
  await page.getByRole("tab", { name: "RAG 검색 실험실" }).click();
  await page.getByRole("button", { name: "검색 실행" }).click();
  await expect(
    page.getByRole("region", { name: "검색 결과 표" }),
  ).toBeVisible();
  await shot("rag");
  await shot("rag-full", page, true);

  await page.getByRole("tab", { name: "LangGraph 실행" }).click();
  const calc = page.getByLabel("비용 계산 노드");
  await expect(calc).toBeVisible();
  await calc.click();
  await page.getByLabel("실행 기록").scrollIntoViewIfNeeded();
  await shot("graph");
  await shot("graph-full", page, true);

  // 불가능한 예산: 빈 일정 결과와 해석에서 조정 요청으로 가는 선
  await page.getByRole("link", { name: "TripMate" }).click();
  await page.getByRole("textbox", { name: "총예산" }).fill("10000");
  await page
    .getByRole("form", { name: "여행 조건" })
    .getByRole("button", { name: "일정 만들기" })
    .click();
  await expect(page.getByText("만들어진 일정이 없습니다")).toBeVisible();
  await page.evaluate(() =>
    document
      .getElementById("result-title")!
      .scrollIntoView({ behavior: "instant" }),
  );
  await shot("impossible-result");
  await page.getByRole("link", { name: "개발자 모드" }).click();
  await page.getByRole("tab", { name: "LangGraph 실행" }).click();
  await expect(page.getByLabel("요청 해석 노드")).toBeVisible();
  await page.locator(".react-flow").screenshot({
    path: path.resolve(
      info.config.rootDir,
      "../../.work/shots",
      `${info.project.name}-impossible-graph.png`,
    ),
  });
});
