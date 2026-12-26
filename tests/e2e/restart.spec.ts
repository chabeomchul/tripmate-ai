// 서버를 껐다 켠 뒤에도 일정을 열어 이어서 고치고 지울 수 있는지 확인한다.
// 시험 중에 서버를 꺼야 하므로 다른 시험과 나눠 쓰지 않는 서버를 직접 띄운다.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  chatBox,
  expect,
  generate,
  names,
  noHorizontalScroll,
  resultHeading,
  send,
  test,
  tripFrom,
} from "./common";

const root = path.resolve(__dirname, "../..");
// 두 시험이 동시에 돌아도 겹치지 않게 작업자마다 다른 포트를 쓴다.
const port = 3102 + Number(process.env.TEST_PARALLEL_INDEX ?? 0);
const url = `http://localhost:${port}`;

test.skip(
  !!process.env.E2E_BASE_URL,
  "설정이 만든 빌드로 서버를 띄울 때만 실행",
);
test.use({ baseURL: url });

let data: string;
let server: ChildProcess | undefined;

const answers = () =>
  fetch(url + "/api/config").then(
    (res) => res.ok,
    () => false,
  );
async function start() {
  expect(await answers(), `${port} 포트를 다른 서버가 쓰고 있음`).toBe(false);
  server = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "start",
      "-H",
      "localhost",
      "-p",
      String(port),
    ],
    {
      cwd: root,
      stdio: "ignore",
      env: {
        ...process.env,
        ENABLE_MOCK_MODE: "true",
        ENABLE_DEBUG_MODE: "true",
        PLACE_DATA: "sample",
        TRIP_DATA_DIR: data,
      },
    },
  );
  await expect.poll(answers, { message: "서버 시작" }).toBe(true);
  return server.pid;
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const ended = new Promise((done) => server!.once("exit", done));
  server.kill();
  await ended;
  await expect.poll(answers, { message: "서버 종료" }).toBe(false);
}
const savedFiles = () =>
  readdirSync(data, { recursive: true, encoding: "utf8" }).filter((name) =>
    name.endsWith(".json"),
  );

test.beforeAll(async () => {
  data = mkdtempSync(path.join(tmpdir(), "tripmate-e2e-restart-"));
  await start();
});
test.afterAll(async () => {
  await stop();
  rmSync(data, { recursive: true, force: true });
});

const menu = (page: Page) =>
  page.locator("summary").filter({ hasText: "지난 일정" });
const pinned = (page: Page, name: string) =>
  page
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name, exact: true }) })
    .getByText("고정됨", { exact: true });

test("서버를 껐다 켜도 일정을 열어 고정을 지키며 고치고 지운다", async ({
  page,
}) => {
  const made = await generate(page);
  const card = page.getByRole("article").first();
  const locked = await tripFrom(page, "travel/revise", () =>
    card.getByRole("button", { name: /^고정(?! 해제)/ }).click(),
  );
  const [id] = locked.lockedPlaceIds;
  const kept = made.itinerary[0].visits.find((v) => v.place.id === id)!.place;
  await expect(pinned(page, kept.name)).toBeVisible();
  expect(savedFiles()).toHaveLength(1);

  const before = server!.pid;
  await stop();
  expect(await start(), "새 프로세스").not.toBe(before);

  await page.reload();
  await expect(resultHeading(page)).toHaveCount(0);
  await menu(page).click();
  await noHorizontalScroll(page);
  await page
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: /^일정 삭제:/ }) })
    .getByRole("button")
    .first()
    .click();
  await expect(resultHeading(page)).toBeVisible();
  await expect(pinned(page, kept.name)).toBeVisible();
  await noHorizontalScroll(page);

  await expect(chatBox(page)).toBeVisible();
  const changed = await tripFrom(page, "chat", () =>
    send(page, "둘째 날은 실내 위주로 바꿔줘"),
  );
  expect(changed.threadId).toBe(made.threadId);
  expect(changed.isValid, changed.finalResponse).toBe(true);
  expect(changed.lockedPlaceIds).toEqual([id]);
  expect(names(changed, 1)).toEqual(names(made, 1));
  expect(names(changed, 2)).not.toEqual(names(made, 2));
  expect(changed.itinerary[1].visits.every((v) => v.place.indoor)).toBe(true);
  await expect(pinned(page, kept.name)).toBeVisible();

  await menu(page).click();
  await page.getByRole("button", { name: /^일정 삭제:/ }).click();
  await page
    .getByRole("dialog", { name: "이 일정을 삭제할까요?" })
    .getByRole("button", { name: "삭제" })
    .click();
  await expect(page.getByText("보고 있던 일정을 삭제했습니다")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  expect(savedFiles()).toEqual([]);
  await page.reload();
  await expect(page.getByRole("form", { name: "여행 조건" })).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
});
