// LangGraph 화면: 재조정 분기, 2회 한도, 키보드 선택, 노드 배치. (TC04·09·17)
import type { Page } from "@playwright/test";
import {
  expect,
  generate,
  noHorizontalScroll,
  resultHeading,
  test,
} from "./common";

const TAKEN = "rgb(10, 143, 134)";
const NOT_TAKEN = "rgb(169, 191, 198)";

/** 일정을 만든 뒤 같은 화면 상태로 개발자 모드의 실행 그래프를 연다. */
async function openGraph(page: Page) {
  await page.getByRole("link", { name: "개발자 모드" }).click();
  await page.getByRole("tab", { name: "LangGraph 실행" }).click();
  await expect(page.getByLabel("요청 해석 노드")).toBeVisible();
}

const node = (page: Page, label: string) => page.getByLabel(`${label} 노드`);
/** 선의 색은 접근성 이름이 없어 React Flow의 선 ID로 찾는다. */
const edge = (page: Page, source: string, target: string) =>
  page.locator(`[data-id="${source}-${target}"] path.react-flow__edge-path`);

async function inspectValidation(page: Page, round: number) {
  const detail = page.getByRole("region", { name: "노드 상세" });
  const select = detail.getByLabel("실행 회차");
  const value = await select.locator("option").nth(round).getAttribute("value");
  await select.selectOption(value!);
  return detail;
}

test("저예산: 재조정 분기와 다음 노드 표시", async ({ page }) => {
  const trip = await generate(page, 600000);
  expect(trip.isValid).toBe(true);
  expect(trip.retryCount).toBe(1);
  expect(trip.budgetSummary.total).toBeLessThanOrEqual(600000);
  await expect(resultHeading(page)).toBeVisible();

  await openGraph(page);
  await expect(node(page, "조건 검증")).toContainText("2번 실행");
  await expect(node(page, "일정 수정")).toContainText("재조정 1회차");
  await expect(node(page, "일정 완성")).not.toContainText("실행 기록 없음");
  await expect(node(page, "조건 조정 요청")).toContainText("실행 기록 없음");
  for (const [from, to] of [
    ["validateItinerary", "reviseItinerary"],
    ["reviseItinerary", "retrievePlaces"],
    ["validateItinerary", "finalizeItinerary"],
  ])
    await expect(edge(page, from, to)).toHaveCSS("stroke", TAKEN);
  await expect(
    edge(page, "validateItinerary", "requestUserAdjustment"),
  ).toHaveCSS("stroke", NOT_TAKEN);

  await node(page, "조건 검증").click();
  let detail = await inspectValidation(page, 0);
  await expect(detail).toContainText("다음 노드일정 수정");
  await expect(detail).toContainText("검증 실패, 재시도 0/2회 사용");
  detail = await inspectValidation(page, 1);
  await expect(detail).toContainText("다음 노드일정 완성");
  await expect(detail).toContainText("검증 문제가 없어 확정");
  await noHorizontalScroll(page);
});

test("불가능 예산: 재조정은 2회에서 멈추고 조정 요청", async ({ page }) => {
  const trip = await generate(page, 10000);
  expect(trip.retryCount).toBe(2);
  expect(trip.isValid).toBe(false);

  await openGraph(page);
  await expect(node(page, "조건 검증")).toContainText("3번 실행");
  await expect(node(page, "일정 수정")).toContainText("2번 실행");
  await expect(node(page, "일정 수정")).toContainText("재조정 2회차");
  await expect(node(page, "조건 조정 요청")).not.toContainText(
    "실행 기록 없음",
  );
  await expect(node(page, "일정 완성")).toContainText("실행 기록 없음");
  await expect(page.getByText("재조정 3회차")).toHaveCount(0);
  await expect(
    edge(page, "validateItinerary", "requestUserAdjustment"),
  ).toHaveCSS("stroke", TAKEN);
  await expect(edge(page, "validateItinerary", "finalizeItinerary")).toHaveCSS(
    "stroke",
    NOT_TAKEN,
  );

  await node(page, "조건 검증").click();
  const detail = await inspectValidation(page, 2);
  await expect(detail).toContainText("다음 노드조건 조정 요청");
  await expect(detail).toContainText("재시도 한도 2회를 모두 사용");
  await noHorizontalScroll(page);
});

test("노드를 Tab과 Enter로 고르고, 노드는 겹치거나 잘리지 않는다", async ({
  page,
}) => {
  await generate(page);
  await openGraph(page);

  const boxes = await page.locator(".react-flow__node").evaluateAll((all) =>
    all.map((n) => {
      const r = n.getBoundingClientRect();
      const c = n.closest(".react-flow")!.getBoundingClientRect();
      return {
        id: n.getAttribute("data-id")!,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        inside:
          r.left >= c.left - 1 &&
          r.right <= c.right + 1 &&
          r.top >= c.top - 1 &&
          r.bottom <= c.bottom + 1,
      };
    }),
  );
  expect(boxes).toHaveLength(10);
  expect(boxes.filter((b) => !b.inside).map((b) => b.id)).toEqual([]);
  const overlaps = boxes.flatMap((a, i) =>
    boxes
      .slice(i + 1)
      .filter(
        (b) =>
          a.left < b.right &&
          b.left < a.right &&
          a.top < b.bottom &&
          b.top < a.bottom,
      )
      .map((b) => `${a.id}/${b.id}`),
  );
  expect(overlaps).toEqual([]);

  const detail = page.getByRole("region", { name: "노드 상세" });
  await page.getByRole("button", { name: "현재 여행 조건으로 실행" }).focus();
  const chosen: string[] = [];
  for (let i = 0; i < 40 && chosen.length < 2; i++) {
    await page.keyboard.press("Tab");
    const label = await page.evaluate(() => {
      const el = document.activeElement;
      return el?.classList.contains("react-flow__node")
        ? el.getAttribute("aria-label")
        : null;
    });
    if (!label) continue;
    const title = label.replace(/ 노드$/, "");
    // 지나가지 않은 노드는 상세 대신 안내 문구가 나오므로 건너뛴다.
    if (title === "일정 수정" || title === "조건 조정 요청") continue;
    await page.keyboard.press("Enter");
    await expect(detail.getByRole("heading", { name: title })).toBeVisible();
    chosen.push(title);
  }
  expect(chosen, "Tab으로 도달한 노드").toHaveLength(2);
  await noHorizontalScroll(page);
});
