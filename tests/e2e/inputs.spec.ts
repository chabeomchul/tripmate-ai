// 입력 오류, 관심사·메모 반영, 고정 비용, RAG 점수, 인덱싱, 설정 표시.
// (TC02·03·08·12·13·16·18·22·23·24)
import type { SearchResult } from "../../src/types";
import {
  expect,
  fillDemo,
  form,
  generate,
  names,
  noHorizontalScroll,
  openHome,
  resultHeading,
  submit,
  test,
} from "./common";

test("날짜 오류는 필드에 안내하고 요청을 보내지 않는다", async ({ page }) => {
  const f = await openHome(page);
  let sent = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/travel/generate")) sent++;
  });
  const start = await f.getByLabel("가는 날").inputValue();
  const shift = (days: number) =>
    new Date(Date.parse(start) + days * 86400000).toISOString().slice(0, 10);
  const create = f.getByRole("button", { name: "일정 만들기" });

  for (const end of [shift(-1), shift(7)]) {
    await f.getByLabel("오는 날").fill(end);
    await create.click();
    await expect(f).toContainText("여행 기간은 1~7일이어야 합니다.");
    await expect(f.getByLabel("오는 날")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(f.getByLabel("오는 날")).toBeFocused();
  }
  await f.getByLabel("오는 날").fill("");
  await create.click();
  await expect(f).toContainText("오는 날을 선택하세요.");
  await f.getByLabel("오는 날").fill(shift(2));
  await expect(f).not.toContainText("여행 기간은 1~7일이어야 합니다.");

  // 접힌 영역의 오류는 펼친 뒤 해당 칸으로 이동한다.
  await f.getByText("시간과 장소", { exact: true }).click();
  await f.getByLabel("하루 종료").fill("08:00");
  await f.getByText("시간과 장소", { exact: true }).click();
  await create.click();
  await expect(f).toContainText("하루 종료는 시작보다 늦어야 합니다.");
  await expect(f.getByLabel("하루 종료")).toBeFocused();
  expect(sent).toBe(0);
  await noHorizontalScroll(page);
});

test("날짜 칸은 눌렀을 때만 달력을 연다", async ({ page }) => {
  const f = await openHome(page);
  for (const label of ["가는 날", "오는 날"]) {
    const input = f.getByLabel(label);
    const isOpen = () => input.evaluate((el) => el.matches(":open"));
    // Tab과 focus()로 들어오면 열리지 않는다.
    await input.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    expect(await isOpen(), label).toBe(false);

    const { width, height } = (await input.boundingBox())!;
    // 숫자, 빈 곳, 달력 아이콘
    for (const x of [30, width / 2, width - 20]) {
      await input.click({ position: { x, y: height / 2 } });
      await expect.poll(isOpen, { message: `${label} ${x}` }).toBe(true);
      await page.waitForTimeout(300);
      expect(await isOpen(), `${label} ${x}: 바로 닫힘`).toBe(true);
      await page.keyboard.press("Escape");
      await expect.poll(isOpen).toBe(false);
    }
  }
});

test("달력을 열 수 없는 브라우저에서도 날짜를 직접 입력한다", async ({
  page,
}) => {
  await page.addInitScript(() => {
    HTMLInputElement.prototype.showPicker = () => {
      throw new DOMException("막힘", "NotAllowedError");
    };
  });
  const f = await openHome(page);
  const start = f.getByLabel("가는 날");
  await start.click({ position: { x: 20, y: 20 } });
  await page.keyboard.type("20270115", { delay: 50 });
  await expect(start).toHaveValue("2027-01-15");
});

test("예산 0원과 관심사 없음은 필드에 안내한다", async ({ page }) => {
  const f = await openHome(page);
  await f.getByRole("textbox", { name: "총예산" }).fill("0");
  await f.getByText("자연경관", { exact: true }).click();
  await f.getByText("맛집 탐방", { exact: true }).click();
  await f.getByRole("button", { name: "일정 만들기" }).click();
  await expect(f).toContainText("총예산은 1원 이상 10억 원 이하로");
  await expect(f).toContainText("관심사를 하나 이상 고르세요.");
  await expect(resultHeading(page)).toHaveCount(0);
});

test("총예산 버튼은 금액을 더하고 상한에서 멈추며 초기화한다", async ({
  page,
}) => {
  const f = await openHome(page);
  const budget = f.getByRole("textbox", { name: "총예산" });
  const add = (n: number) =>
    f.getByRole("button", { name: `총예산에 ${n}만원 더하기` });
  const reset = f.getByRole("button", { name: "총예산 초기화" });
  await expect(f.getByRole("button", { name: /만원 더하기$/ })).toHaveCount(3);
  for (const n of [100, 10, 1]) await add(n).click();
  await add(1).press("Enter");
  await expect(budget).toHaveValue("1,920,000");
  await expect(f).toContainText("예산 1,920,000원, 항공권 제외");

  await reset.press("Space");
  await expect(budget).toHaveValue("");
  await expect(reset).toBeFocused();
  await expect(f).toContainText("총예산을 입력하세요");
  await expect(f).toContainText("항공료를 뺀 전체 인원 예산");
  await f.getByRole("button", { name: "일정 만들기" }).click();
  await expect(f).toContainText("총예산은 1원 이상 10억 원 이하로");
  await expect(budget).toBeFocused();
  await add(10).click();
  await expect(f).not.toContainText("총예산은 1원 이상 10억 원 이하로");

  await budget.fill("999500000");
  await add(100).press("Enter");
  await expect(budget).toHaveValue("1,000,000,000");
  for (const n of [100, 10, 1]) {
    await expect(add(n)).toBeDisabled();
    await expect(add(n)).toHaveCSS("opacity", "0.5");
  }
  // 상한에 닿아도 키보드 사용자가 자리를 잃지 않고, 직접 넣은 더 큰 값은 줄지 않는다.
  await expect(add(100)).toBeFocused();
  await budget.fill("9999999999");
  const over = await budget.inputValue();
  await expect(add(100)).toBeDisabled();
  await add(100).press("Enter");
  await expect(add(100)).toBeFocused();
  await expect(budget).toHaveValue(over);
  await reset.click();
  await expect(add(100)).toBeEnabled();

  // 손가락으로 누를 크기를 지키고, 글자가 버튼 밖으로 나가거나 꺾이지 않는다.
  for (const width of [320, 390, 768, 800, 1024, 1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const button of [add(100), add(10), add(1), reset]) {
      const box = await button.evaluate((b) => {
        const text = document.createRange();
        text.selectNodeContents(b);
        const [outer, inner] = [b, text].map((x) => x.getBoundingClientRect());
        return {
          height: outer.height,
          spare: outer.width - inner.width,
          lines: inner.height,
        };
      });
      expect(box.height, `${width}px`).toBeGreaterThanOrEqual(44);
      expect(box.spare, `${width}px`).toBeGreaterThanOrEqual(4);
      expect(box.lines, `${width}px`).toBeLessThan(30);
    }
    await noHorizontalScroll(page);
  }
});

test("인원은 두 자리여도 한 줄로 칸 안에 보인다", async ({ page }) => {
  const f = await openHome(page);
  for (const label of ["성인", "어린이"]) {
    const more = f.getByRole("button", { name: `${label} 늘리기` });
    while (await more.isEnabled()) await more.click();
  }
  for (const width of [320, 390, 768, 800, 900, 1023, 1024, 1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const id of ["trip-adults", "trip-children"]) {
      const output = page.locator(`#${id}`);
      await expect(output).toHaveText("30명");
      const fit = await output.evaluate((o) => {
        const text = o.getBoundingClientRect();
        const [less, more] = [o.previousElementSibling, o.nextElementSibling];
        return {
          lines: text.height,
          left: text.left - less!.getBoundingClientRect().right,
          right: more!.getBoundingClientRect().left - text.right,
          inside:
            o.parentElement!.getBoundingClientRect().right -
            more!.getBoundingClientRect().right,
        };
      });
      expect(fit.lines, `${width}px`).toBeLessThan(30);
      for (const gap of [fit.left, fit.right, fit.inside])
        expect(gap, `${width}px`).toBeGreaterThanOrEqual(0);
    }
    await noHorizontalScroll(page);
  }
});

test("중학생 동반 액티비티 관심사가 일정에 보인다", async ({ page }) => {
  await fillDemo(page, 800000);
  await form(page).getByText("자연경관", { exact: true }).click();
  const trip = await submit(page);
  expect(trip.preferences.interests).toEqual(["액티비티"]);
  expect(trip.preferences.children).toBe(1);
  await expect(page.getByText("성인 2명, 어린이 1명").first()).toBeVisible();
  const day = trip.itinerary.find((d) =>
    d.visits.some((v) => v.place.category === "activity"),
  );
  expect(day, "액티비티가 있는 날").toBeTruthy();
  await page.getByRole("tab", { name: `${day!.day}일차` }).click();
  await expect(
    page.getByRole("article").getByText("액티비티", { exact: true }).first(),
  ).toBeVisible();
});

test("실내 요청 메모가 일정에 반영된다", async ({ page }) => {
  await fillDemo(page, 800000);
  await form(page)
    .getByLabel("더 바라는 점")
    .fill("비 예보가 있어요. 실내 위주로 부탁해요.");
  const trip = await submit(page);
  const visits = trip.itinerary.flatMap((d) => d.visits);
  // 카드에는 실내 여부가 표시되지 않아 응답의 값으로 판정하고 화면 이름과 맞춘다.
  expect(visits.filter((v) => v.place.indoor).length * 2).toBeGreaterThan(
    visits.length,
  );
  for (const name of names(trip, 1))
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
});

test("결제한 숙박비가 예산을 넘으면 초과를 알린다", async ({ page }) => {
  await fillDemo(page, 800000);
  const f = form(page);
  await f.getByText("예약과 비용", { exact: true }).click();
  await f
    .getByRole("checkbox", { name: "이미 예약했어요", exact: true })
    .check();
  await f.getByLabel("숙소 결제 금액").fill("900000");
  const trip = await submit(page);
  expect(trip.isValid).toBe(false);
  expect(trip.budgetSummary.paid).toBe(900000);
  await expect(
    page.getByRole("listitem").filter({ hasText: /예산 초과 \d+원/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("term").filter({ hasText: "예산 초과" }),
  ).toBeVisible();
  await noHorizontalScroll(page);
});

async function openLab(page: import("@playwright/test").Page) {
  await page.goto("/developer");
  await page.getByRole("tab", { name: "RAG 검색 실험실" }).click();
  return page.getByRole("form", { name: "검색 조건" });
}

test("RAG 표의 유사도와 최종 점수가 응답과 같다", async ({ page }) => {
  const lab = await openLab(page);
  await lab.getByLabel("검색어").fill("비 오는 날 중학생 체험");
  const pending = page.waitForResponse((r) => r.url().endsWith("/api/search"));
  await lab.getByRole("button", { name: "검색 실행" }).click();
  const result = (await (await pending).json()) as SearchResult;
  const table = page.getByRole("region", { name: "검색 결과 표" });
  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(result.hits.length);
  for (const [i, hit] of result.hits.entries()) {
    await expect(rows.nth(i)).toContainText(hit.place.name);
    await expect(rows.nth(i).getByRole("cell").nth(1)).toHaveText(
      hit.similarity.toFixed(3),
    );
    await expect(rows.nth(i).getByRole("cell").nth(2)).toHaveText(
      hit.score.toFixed(3),
    );
  }
  await page.getByText("원문 검색 (raw)", { exact: true }).last().click();
  await expect(rows).toHaveCount(result.raw.length);
  await expect(rows.first().getByRole("cell").nth(1)).toHaveText(
    result.raw[0].similarity.toFixed(3),
  );
  await noHorizontalScroll(page);
});

test("Mock 인덱싱은 임베딩을 호출하지 않았다고 알린다", async ({ page }) => {
  await openLab(page);
  const button = page.getByRole("button", { name: "데이터 인덱싱" });
  for (let i = 0; i < 2; i++) {
    const pending = page.waitForResponse((r) =>
      r.url().endsWith("/api/knowledge/index"),
    );
    await button.click();
    expect(await (await pending).json()).toEqual({
      cacheHits: 0,
      embedded: 0,
      model: "Mock",
    });
    await expect(
      page.getByRole("status").filter({ hasText: "인덱싱을 마쳤습니다" }),
    ).toContainText("임베딩 API를 호출하지 않았습니다");
  }
});

test("다른 브라우저 세션에는 지난 일정이 보이지 않는다", async ({
  page,
  browser,
}) => {
  const trip = await generate(page);
  await expect(page.getByText("지난 일정", { exact: true })).toBeAttached();
  const other = await browser.newContext();
  const second = await other.newPage();
  await openHome(second);
  await expect(second.getByText("지난 일정", { exact: true })).toHaveCount(0);
  expect(
    (await second.request.get(`/api/travel/${trip.threadId}`)).status(),
  ).toBe(404);
  await other.close();
});

test("설정이 없다는 응답이면 안내하고 생성 버튼을 막는다", async ({ page }) => {
  // 키 없는 서버를 띄우지 않고 설정 응답만 바꿔 화면 표시를 확인한다.
  await page.route("**/api/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        mock: false,
        mockSearch: false,
        provider: "openai",
        embeddingProvider: "openai",
        configured: false,
      },
    });
  });
  await page.goto("/");
  await expect(page.getByText("AI 연결 설정이 필요합니다")).toBeVisible();
  await expect(page.getByText("Mock으로 바꾸지 않습니다")).toBeVisible();
  await expect(
    form(page).getByRole("button", { name: "일정 만들기" }),
  ).toBeDisabled();
  await noHorizontalScroll(page);
});

test("틀린 설정값은 변수 이름을 안내한다", async ({ page }) => {
  await page.route("**/api/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        mock: false,
        configured: false,
        provider: "unknown",
        invalidSettings: ["LLM_PROVIDER"],
      },
    });
  });
  await page.goto("/");
  await expect(
    page.getByText("LLM_PROVIDER(anthropic 또는 openai)"),
  ).toBeVisible();
  await expect(
    form(page).getByRole("button", { name: "일정 만들기" }),
  ).toBeDisabled();
});
