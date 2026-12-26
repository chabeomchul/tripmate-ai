// 장소 삭제·교체·고정 해제와 수정 전후 비교. (TC14·25)
import type { Page } from "@playwright/test";
import type { Trip } from "../../src/types";
import {
  expect,
  generate,
  names,
  noHorizontalScroll,
  test,
  tripFrom,
} from "./common";

const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
const places = (t: Trip["itinerary"]) =>
  new Map(
    t.flatMap((d) =>
      d.visits.map(
        (v) =>
          [
            v.place.id,
            { name: v.place.name, slot: `${d.day}일차 ${v.arrival}` },
          ] as const,
      ),
    ),
  );

/** 둘째 날 방문지 카드의 버튼을 누르고 새 결과를 받는다. */
async function act(page: Page, index: number, button: RegExp) {
  await page.getByRole("tab", { name: "2일차" }).click();
  return tripFrom(page, "travel/revise", () =>
    page
      .getByRole("article")
      .nth(index)
      .getByRole("button", { name: button })
      .click(),
  );
}

/** 비교 탭의 모든 줄이 전후 일정의 날짜·시각과 일치하는지 확인한다. */
async function checkCompare(page: Page, before: Trip, after: Trip) {
  expect(after.restored, after.finalResponse).toBe(false);
  expect(after.previousItinerary).toEqual(before.itinerary);
  expect(after.previousBudget).toEqual(before.budgetSummary);
  await page.getByRole("tab", { name: "수정 전후" }).click();
  const panel = page.getByRole("tabpanel");
  const a = places(before.itinerary);
  const b = places(after.itinerary);
  let changed = 0;
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const old = a.get(id);
    const now = b.get(id);
    const kind = !old
      ? "추가"
      : !now
        ? "삭제"
        : old.slot === now.slot
          ? "그대로"
          : old.slot.slice(0, 3) === now.slot.slice(0, 3)
            ? "시간 변경"
            : "날짜 변경";
    if (kind !== "그대로") changed++;
    const name = (now ?? old)!.name;
    const row = panel.getByRole("row").filter({
      has: page.getByRole("rowheader", {
        name: `${name} ${kind}`,
        exact: true,
      }),
    });
    await expect(row, name).toHaveCount(1);
    await expect(row.getByRole("cell").nth(0)).toHaveText(old?.slot ?? "없음");
    await expect(row.getByRole("cell").nth(1)).toHaveText(now?.slot ?? "없음");
  }
  expect(changed).toBeGreaterThan(0);
  await expect(
    panel.getByRole("heading", { name: `장소 ${changed}곳이 달라졌습니다` }),
  ).toBeVisible();

  const [x, y] = [before.budgetSummary.total, after.budgetSummary.total];
  await expect(
    panel.getByRole("heading", {
      name:
        x === y
          ? "총비용은 그대로입니다"
          : `총비용이 ${won(Math.abs(y - x))} ${y > x ? "늘었습니다" : "줄었습니다"}`,
    }),
  ).toBeVisible();
  const total = panel
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: "총액" }) });
  await expect(total).toContainText(won(x));
  await expect(total).toContainText(won(y));
  await noHorizontalScroll(page);
  await page.getByRole("tab", { name: "날짜별 일정" }).click();
}

test("장소 삭제: 다른 날은 그대로이고 비교에 삭제로 보인다", async ({
  page,
}) => {
  const before = await generate(page);
  const target = before.itinerary[1].visits[1].place;
  const after = await act(page, 1, /^삭제/);
  expect(names(after, 2)).not.toContain(target.name);
  expect(names(after, 1)).toEqual(names(before, 1));
  expect(names(after, 3)).toEqual(names(before, 3));
  await checkCompare(page, before, after);
  await page.getByRole("tab", { name: "2일차" }).click();
  await expect(page.getByRole("article")).toHaveCount(names(after, 2).length);
  await expect(
    page.getByRole("heading", { name: target.name, exact: true }),
  ).toHaveCount(0);
});

test("장소 교체: 이전 장소는 삭제, 새 장소는 추가로 보인다", async ({
  page,
}) => {
  const before = await generate(page);
  const target = before.itinerary[1].visits[0].place;
  const after = await act(page, 0, /^대체/);
  expect(names(after, 2)).not.toContain(target.name);
  expect(names(after, 1)).toEqual(names(before, 1));
  expect(names(after, 3)).toEqual(names(before, 3));
  expect(names(after, 2).some((n) => !names(before, 2).includes(n))).toBe(true);
  await checkCompare(page, before, after);
});

test("고정 해제하면 다시 삭제·교체할 수 있다", async ({ page }) => {
  await generate(page);
  const locked = await act(page, 1, /^고정\s*:/);
  expect(locked.lockedPlaceIds).toHaveLength(1);
  const card = page.getByRole("article").nth(1);
  await expect(card.getByText("고정됨", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: /^대체/ })).toBeDisabled();

  const unlocked = await act(page, 1, /^고정 해제/);
  expect(unlocked.lockedPlaceIds).toEqual([]);
  await expect(card.getByText("고정됨", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^대체/ })).toBeEnabled();
  await expect(card.getByRole("button", { name: /^삭제/ })).toBeEnabled();
  await noHorizontalScroll(page);
});
