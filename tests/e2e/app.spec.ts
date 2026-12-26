// 화면 E2E: Mock 서버에서 시연 흐름을 사용자의 눈에 보이는 문구와 역할로 따라간다.
import type { SearchResult } from "../../src/types";
import {
  chatBox,
  expect,
  form,
  generate,
  names,
  noHorizontalScroll,
  test,
  tripFrom,
} from "./common";

test("조건 입력 후 일정 생성", async ({ page }) => {
  await page.goto("/");
  await noHorizontalScroll(page);
  const trip = await generate(page);
  expect(trip.isValid).toBe(true);
  for (const day of [1, 2, 3]) {
    await page.getByRole("tab", { name: `${day}일차` }).click();
    await expect(page.getByRole("article")).toHaveCount(
      names(trip, day).length,
    );
    for (const name of names(trip, day))
      await expect(
        page.getByRole("heading", { name, exact: true }),
      ).toBeVisible();
  }
  await noHorizontalScroll(page);
});

test("가는 날을 키보드로 이어 입력해도 화면이 유지된다", async ({ page }) => {
  await page.goto("/");
  const f = form(page);
  const submit = f.getByRole("button", { name: "일정 만들기" });
  await expect(submit).toBeEnabled();
  const start = f.getByLabel("가는 날");
  await expect(start).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);

  // focus()는 첫 칸(연도)에 커서를 둔다. 8자리를 끊지 않고 친다.
  await start.focus();
  await page.keyboard.type("20270115", { delay: 50 });
  await expect(start).toHaveValue("2027-01-15");
  await expect(f).toBeVisible();

  // 오는 날이 더 빨랐다면 화면이 같은 날로 맞춘다.
  const end = await f.getByLabel("오는 날").inputValue();
  const trip = await tripFrom(page, "travel/generate", () => submit.click());
  expect(trip.preferences.startDate).toBe("2027-01-15");
  expect(trip.preferences.endDate).toBe(end);
  expect(trip.itinerary[0].date).toBe("2027-01-15");
  await expect(
    page.getByRole("heading", { name: `제주 ${trip.itinerary.length}일 일정` }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: /^1월 15일/ })).toBeVisible();
  await noHorizontalScroll(page);
});

test("장소 고정 후 채팅으로 둘째 날 실내 변경", async ({ page }) => {
  const before = await generate(page);
  await page.getByRole("tab", { name: "2일차" }).click();
  // 첫 방문지(실외)를 고정하면 바뀔 곳이 없으므로 둘째 방문지를 고정한다.
  const locked = before.itinerary[1].visits[1].place;
  const card = page.getByRole("article").nth(1);
  await card.getByRole("button", { name: /^고정\s*:/ }).click();
  await expect(card.getByText("고정됨", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: /^삭제/ })).toBeDisabled();

  const chat = chatBox(page);
  await chat
    .getByRole("textbox", { name: "바꾸고 싶은 점" })
    .fill("비 예보가 있어. 둘째 날 일정을 실내 위주로 바꿔줘");
  const after = await tripFrom(page, "chat", () =>
    chat.getByRole("button", { name: "보내기" }).click(),
  );

  const day2 = after.itinerary[1].visits.map((v) => v.place);
  expect(day2.map((p) => p.id)).toContain(locked.id);
  for (const p of day2)
    expect(p.indoor || p.id === locked.id, p.name).toBe(true);
  expect(names(after, 1)).toEqual(names(before, 1));
  expect(names(after, 3)).toEqual(names(before, 3));
  for (const p of day2)
    await expect(
      page.getByRole("heading", { name: p.name, exact: true }),
    ).toBeVisible();

  await page.getByRole("tab", { name: "수정 전후" }).click();
  await expect(page.getByRole("tabpanel")).toContainText("지금");
  await noHorizontalScroll(page);
});

test("불가능한 예산이면 사유를 표시한다", async ({ page }) => {
  const trip = await generate(page, 10000);
  expect(trip.isValid).toBe(false);
  expect(trip.retryCount).toBe(0);
  expect(trip.itinerary).toEqual([]);
  await expect(page.getByText("만들어진 일정이 없습니다")).toBeVisible();
  await expect(
    page.getByText("아직 맞추지 못한 조건이 있습니다"),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: /예산 초과 \d+원/ }),
  ).toBeVisible();
  await noHorizontalScroll(page);
});

test("RAG 검색 실험실 필터", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "개발자 모드" }).click();
  await page.getByRole("tab", { name: "RAG 검색 실험실" }).click();
  const lab = page.getByRole("form", { name: "검색 조건" });
  const search = async () => {
    const pending = page.waitForResponse((r) =>
      r.url().endsWith("/api/search"),
    );
    await lab.getByRole("button", { name: "검색 실행" }).click();
    return (await (await pending).json()) as SearchResult;
  };
  await lab.getByLabel("검색어").fill("비 오는 날 중학생 체험");

  await lab.getByRole("checkbox", { name: "실내만" }).check();
  await lab.getByLabel("Top K").fill("5");
  const indoor = await search();
  expect(indoor.hits.length).toBeGreaterThan(0);
  expect(indoor.hits.length).toBeLessThanOrEqual(5);
  expect(indoor.hits.every((h) => h.place.indoor)).toBe(true);
  const table = page.getByRole("region", { name: "검색 결과 표" });
  await expect(table.getByRole("rowheader")).toHaveCount(indoor.hits.length);

  await lab.getByRole("checkbox", { name: "실내만" }).uncheck();
  await lab.getByLabel("카테고리").selectOption({ label: "액티비티" });
  const activity = await search();
  expect(activity.hits.length).toBeGreaterThan(0);
  expect(activity.hits.every((h) => h.place.category === "activity")).toBe(
    true,
  );

  await lab.getByLabel("유사도 임계값").fill("1");
  expect((await search()).hits).toEqual([]);
  await expect(
    page.getByText("조건에 맞는 장소가 없습니다", { exact: false }),
  ).toBeVisible();
  await noHorizontalScroll(page);
});

test("LangGraph 실행과 노드 상세", async ({ page }) => {
  await page.goto("/developer");
  await page.getByRole("tab", { name: "LangGraph 실행" }).click();
  const run = page.getByRole("button", { name: "현재 여행 조건으로 실행" });
  await expect(run).toBeEnabled();
  const pending = page.waitForResponse((r) =>
    r.url().endsWith("/api/travel/generate"),
  );
  await run.click();
  await (await pending).finished();
  await expect(run).toBeEnabled();

  await page.getByLabel("비용 계산 노드").click();
  const detail = page.getByRole("region", { name: "노드 상세" });
  await expect(
    detail.getByRole("heading", { name: "비용 계산" }),
  ).toBeVisible();
  await detail.getByRole("tab", { name: "입력과 출력" }).click();
  await expect(
    detail.getByRole("heading", { name: "출력", exact: true }),
  ).toBeVisible();
  await detail.getByRole("tab", { name: /^Tool [1-9]/ }).click();
  await expect(detail.getByRole("listitem").first()).toBeVisible();
  await noHorizontalScroll(page);
});
