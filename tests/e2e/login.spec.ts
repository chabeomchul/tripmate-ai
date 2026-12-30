// 로그인 화면, 만료, 로그아웃. 서버의 로그인 약속을 page.route로 흉내 내고 나머지는 Mock 서버가 답한다.
import type { Page } from "@playwright/test";
import {
  chatBox,
  expect,
  form,
  generate,
  names,
  noHorizontalScroll,
  openHome,
  resultHeading,
  send,
  test,
} from "./common";

// 주입한 401·429·503과 연결 실패는 브라우저가 콘솔에 남긴다.
test.use({ allowConsole: [/^Failed to load resource/] });

// 이 파일의 가짜 서버에만 있는 계정이다.
const accounts: Record<string, string> = {
  "jeju-1": "fake-password-1",
  "jeju-2": "fake-password-2",
};

/** 로그인이 켜진 서버. user를 null로 바꾸면 쿠키가 만료된 것과 같다. */
async function fakeLogin(page: Page, user: string | null = null) {
  const server = {
    user,
    /** 다음 로그인 요청에 대신 줄 답. 0은 연결 실패다. */
    reply: null as null | { status: number; error: string },
    logoutFails: false,
    logins: 0,
  };
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/api/login") {
      server.logins++;
      const { id, password } = request.postDataJSON();
      if (server.reply) {
        const { status, error } = server.reply;
        return status
          ? route.fulfill({ status, json: { error } })
          : route.abort();
      }
      if (accounts[id] !== password)
        return route.fulfill({ status: 401, json: { error: "틀림" } });
      server.user = id;
      return route.fulfill({ json: { ok: true, user: id } });
    }
    if (path === "/api/logout") {
      if (server.logoutFails)
        return route.fulfill({ status: 500, json: { error: "서버 오류" } });
      server.user = null;
      return route.fulfill({ json: { ok: true } });
    }
    if (path.startsWith("/api/")) {
      if (!server.user)
        return route.fulfill({
          status: 401,
          json: { error: "로그인하세요.", loginRequired: true },
        });
      if (path !== "/api/config") return route.fallback();
      const response = await route.fetch();
      return route.fulfill({
        response,
        json: { ...(await response.json()), user: server.user },
      });
    }
    // 화면 요청은 문서든 클라이언트 이동(RSC)이든 로그인 화면으로 돌려보낸다.
    if (!server.user && (path === "/" || path === "/developer"))
      return route.fulfill({
        status: 307,
        headers: { location: `/login?next=${encodeURIComponent(path)}` },
      });
    return route.fallback();
  });
  return server;
}

const loginForm = (page: Page) => page.getByRole("form", { name: "로그인" });
async function login(page: Page, id = "jeju-1", password = accounts[id]) {
  const f = loginForm(page);
  await f.getByRole("textbox", { name: "ID", exact: true }).fill(id);
  await f.getByLabel("비밀번호", { exact: true }).fill(password);
  await f.getByRole("button", { name: "로그인", exact: true }).click();
}
const userMenu = (page: Page) =>
  page.locator("summary", { hasText: "로그인한 ID" });
const expired = (page: Page) =>
  page.getByRole("dialog", { name: "다시 로그인해 주세요" });

test("로그인하면 원래 가려던 화면으로 가고 메뉴에 ID가 보인다", async ({
  page,
}) => {
  await fakeLogin(page);
  await page.goto("/developer");
  await expect(page).toHaveURL(/\/login\?next=%2Fdeveloper$/);
  await expect(page.getByRole("heading", { name: "로그인" })).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await noHorizontalScroll(page);
  await login(page);
  await expect(page).toHaveURL(/\/developer$/);
  await expect(
    page.getByRole("heading", { name: "개발자 모드" }),
  ).toBeVisible();
  await expect(userMenu(page)).toContainText("jeju-1");
  await noHorizontalScroll(page);
  // 로그인하기 전에 받은 화면이 남아 있으면 다시 로그인 화면으로 돌아간다.
  await page.getByRole("link", { name: /TripMate/ }).click();
  await expect(form(page)).toBeVisible();
  await expect(page).toHaveURL(/:\d+\/$/);
});

test("비밀번호 관리자와 키보드로 쓸 수 있다", async ({ page }) => {
  await fakeLogin(page);
  await page.goto("/login");
  const f = loginForm(page);
  const id = f.getByRole("textbox", { name: "ID", exact: true });
  const password = f.getByLabel("비밀번호", { exact: true });
  await expect(id).toHaveAttribute("autocomplete", "username");
  await expect(password).toHaveAttribute("autocomplete", "current-password");
  await expect(password).toHaveAttribute("type", "password");
  await id.focus();
  await page.keyboard.press("Enter");
  await expect(f).toContainText("ID를 입력하세요.");
  await expect(f).toContainText("비밀번호를 입력하세요.");
  await expect(id).toBeFocused();
  await page.keyboard.type("jeju-1");
  await page.keyboard.press("Tab");
  await page.keyboard.type(accounts["jeju-1"]);
  await page.keyboard.press("Tab");
  const show = f.getByRole("button", { name: "비밀번호 보기" });
  await expect(show).toBeFocused();
  await page.keyboard.press("Space");
  await expect(show).toHaveAttribute("aria-pressed", "true");
  await expect(password).toHaveAttribute("type", "text");
  await expect(password).toHaveValue(accounts["jeju-1"]);
  await password.press("Enter");
  await expect(form(page)).toBeVisible();
});

test("로그인 실패의 이유를 알리고 입력한 ID를 남긴다", async ({ page }) => {
  const server = await fakeLogin(page);
  await page.goto("/login");
  const f = loginForm(page);
  const alert = f.getByRole("alert");
  await login(page, "jeju-1", "wrong");
  await expect(alert).toContainText("ID 또는 비밀번호가 맞지 않습니다");
  await expect(f.getByRole("textbox", { name: "ID", exact: true })).toHaveValue(
    "jeju-1",
  );
  await expect(f.getByLabel("비밀번호", { exact: true })).toBeFocused();
  for (const [status, error, title] of [
    [429, "10분 뒤 다시 시도하세요.", "로그인 시도가 너무 많습니다"],
    [503, "LOGIN_SECRET을 확인하세요.", "로그인 설정에 문제가 있습니다"],
    [0, "서버에 연결하지 못했습니다", "로그인하지 못했습니다"],
  ] as const) {
    server.reply = { status, error };
    await login(page);
    await expect(alert).toContainText(title);
    await expect(alert).toContainText(error);
    await noHorizontalScroll(page);
  }
  server.reply = null;
  await login(page);
  await expect(form(page)).toBeVisible();
});

test("로그인하는 동안 진행을 보여 주고 두 번 보내지 않는다", async ({
  page,
}) => {
  const server = await fakeLogin(page);
  let release = () => {};
  const wait = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/login", async (route) => {
    await wait;
    await route.fallback();
  });
  await page.goto("/login");
  await login(page);
  const button = page.getByRole("button", { name: "로그인하는 중" });
  await expect(button).toBeDisabled();
  await page.getByLabel("비밀번호", { exact: true }).press("Enter");
  release();
  await expect(form(page)).toBeVisible();
  expect(server.logins).toBe(1);
});

test("다른 사이트로 보내는 next는 따르지 않는다", async ({ page }) => {
  await fakeLogin(page);
  await page.goto("/login?next=%2F.%2F%2Fexample.com");
  await login(page);
  await expect(form(page)).toBeVisible();
  await expect(page).toHaveURL(/:\d+\/$/);
});

test("쓰던 중 만료되면 안내하고 다시 로그인하면 이어서 한다", async ({
  page,
}) => {
  const server = await fakeLogin(page, "jeju-1");
  const trip = await generate(page);
  await form(page).getByLabel("더 바라는 점").fill("많이 걷지 않게");
  const box = chatBox(page).getByRole("textbox", { name: "바꾸고 싶은 점" });
  await box.fill("아직 보내지 않은 글");

  server.user = null;
  await chatBox(page)
    .getByRole("button", { name: "비용을 더 줄여 주세요" })
    .click();
  await expect(expired(page)).toBeVisible();
  await noHorizontalScroll(page);
  // 닫아도 화면은 그대로이고, 다시 시도하면 또 알려 준다.
  await page.keyboard.press("Escape");
  await expect(expired(page)).toHaveCount(0);
  await expect(resultHeading(page)).toBeVisible();
  const retry = page.getByRole("button", { name: "다시 시도" }).first();
  await retry.click();
  await expired(page).getByRole("button", { name: "로그인하러 가기" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await login(page);
  await expect(resultHeading(page)).toBeVisible();
  await expect(form(page).getByLabel("더 바라는 점")).toHaveValue(
    "많이 걷지 않게",
  );
  await expect(chatBox(page)).toContainText("비용을 더 줄여 주세요");
  for (const name of names(trip, 1))
    await expect(page.locator("#main")).toContainText(name);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await send(page, "일정을 조금 더 여유롭게 해 주세요");
  await expect(chatBox(page)).toContainText("여유롭게 해 주세요");
});

test("만료된 뒤 다른 ID로 로그인하면 앞 사람의 내용이 보이지 않는다", async ({
  page,
}) => {
  const server = await fakeLogin(page, "jeju-1");
  await generate(page);
  await form(page).getByLabel("더 바라는 점").fill("앞 사람의 메모");
  server.user = null;
  await form(page).getByRole("button", { name: "일정 만들기" }).click();
  await expired(page).getByRole("button", { name: "로그인하러 가기" }).click();
  await login(page, "jeju-2");
  await expect(userMenu(page)).toContainText("jeju-2");
  await expect(form(page).getByLabel("더 바라는 점")).toHaveValue("");
  await expect(resultHeading(page)).toHaveCount(0);
});

test("로그아웃하면 일정을 지우고 로그인 화면으로 간다", async ({ page }) => {
  const server = await fakeLogin(page, "jeju-1");
  await generate(page);
  await userMenu(page).click();
  const leave = page.getByRole("button", { name: "로그아웃" });
  await noHorizontalScroll(page);
  server.logoutFails = true;
  await leave.click();
  await expect(page.getByRole("navigation").getByRole("alert")).toContainText(
    "로그아웃하지 못했습니다",
  );
  await expect(resultHeading(page)).toBeVisible();
  server.logoutFails = false;
  await leave.click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(resultHeading(page)).toHaveCount(0);
  await page.goBack().catch(() => null);
  await expect(resultHeading(page)).toHaveCount(0);
});

test("로그인 기능이 꺼져 있으면 메뉴가 그대로이고 /login은 첫 화면으로 간다", async ({
  page,
}) => {
  await openHome(page);
  await expect(userMenu(page)).toHaveCount(0);
  await page.goto("/login");
  await expect(form(page)).toBeVisible();
});
