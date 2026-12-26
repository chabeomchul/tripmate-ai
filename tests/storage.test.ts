// 일정 저장 테스트. 임시 폴더만 쓰고, 재시작은 새 프로세스를 띄워 확인한다.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { Trip } from "../src/types";
import { generate, get, ndjson, post, remove, session, trip } from "./api";
import { family } from "./helpers";

const root = mkdtempSync(path.join(tmpdir(), "tripmate-storage-"));
let folder: string;
let count = 0;
after(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  folder = path.join(root, String(++count));
  Object.assign(process.env, {
    TRIP_DATA_DIR: folder,
    ENABLE_MOCK_MODE: "true",
    ENABLE_DEBUG_MODE: "true",
  });
  forget();
});

/** 메모리의 세션을 비워 파일에서 다시 읽게 한다. */
const forget = () =>
  (globalThis as { tripSessions?: Map<string, unknown> }).tripSessions?.clear();
const files = () =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => path.join(f.parentPath, f.name))
    : [];
const config = async (cookie: string) =>
  (await (await get("config", cookie)).json()) as {
    busy: boolean;
    storageWarnings: string[];
    history: {
      runId: string;
      threadId: string;
      title: string;
      savedAt: string;
      hasLogs: boolean;
    }[];
  };
const open = async (t: Trip, cookie: string) =>
  (await (await get("travel/" + t.threadId, cookie)).json()) as Trip;
const edit = (t: Trip, action: string, more: object = {}) => ({
  threadId: t.threadId,
  message: "",
  action,
  ...more,
});
const revise = async (t: Trip, cookie: string, action: string, more?: object) =>
  (await trip("travel/revise", edit(t, action, more), cookie)).trip;
const ids = (t: Trip, day?: number) =>
  t.itinerary
    .filter((d) => !day || d.day === day)
    .flatMap((d) => d.visits.map((v) => v.place.id));

function restarted<T extends unknown[]>(
  steps: { path: string; body?: object }[],
  cookie?: string,
) {
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", path.join(__dirname, "storage-process.ts")],
    {
      input: JSON.stringify({ cookie, steps }),
      encoding: "utf8",
      maxBuffer: 1e8,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout) as { cookie: string; results: T };
}

test("서버를 다시 켜도 일정, 목록, 조건이 남고 모든 변경이 이어진다", () => {
  const first = restarted<[Trip]>([
    { path: "travel/generate", body: family() },
  ]);
  const { cookie } = first;
  const [made] = first.results;
  const kept = ids(made, 1)[0];
  const second = restarted<[Trip, Trip]>(
    [
      { path: "travel/revise", body: edit(made, "lock", { placeId: kept }) },
      { path: "chat", body: edit(made, "chat", { message: "둘째 날 실내" }) },
    ],
    cookie,
  );
  const indoor = second.results[1];
  assert.deepEqual(indoor.lockedPlaceIds, [kept]);
  assert.deepEqual(ids(indoor, 1), ids(made, 1));

  const replaced = indoor.itinerary[1].visits.find(
    (v) => v.place.category === "restaurant",
  )!.place.id;
  const deleted = ids(indoor, 3)[0];
  const third = restarted<
    [Trip, Trip, Trip, Trip, { history: { runId: string }[] }]
  >(
    [
      { path: "travel/" + made.threadId },
      {
        path: "travel/revise",
        body: edit(made, "replace", { placeId: replaced }),
      },
      {
        path: "travel/revise",
        body: edit(made, "delete", { placeId: deleted }),
      },
      { path: "travel/revise", body: edit(made, "unlock", { placeId: kept }) },
      { path: "config" },
    ],
    cookie,
  );
  const [opened, afterReplace, afterDelete, unlocked, { history }] =
    third.results;
  assert.deepEqual(opened, indoor);
  assert.ok(afterReplace.isValid && !ids(afterReplace).includes(replaced));
  // 대화로 받은 "둘째 날 실내" 조건은 화면용 Trip에 없고 그래프 상태에만 있다.
  assert.ok(
    afterReplace.itinerary[1].visits.every((v) => v.place.indoor),
    "재시작 전 대화 조건을 지킨다",
  );
  assert.ok(afterReplace.lockedPlaceIds.includes(kept));
  assert.ok(!ids(afterDelete).includes(deleted));
  assert.ok(
    !ids(afterDelete).includes(replaced),
    "교체한 장소를 되살리지 않는다",
  );
  assert.deepEqual(unlocked.lockedPlaceIds, []);
  assert.deepEqual(
    history.map((h) => h.runId),
    [unlocked, afterDelete, afterReplace, indoor, second.results[0], made].map(
      (t) => t.runId,
    ),
  );
});

test("쿠키는 1년 유지하고, 24시간이 지나면 파일에서 다시 읽는다", async (t) => {
  const { GET } = await import("../src/app/api/[...path]/route");
  const { NextRequest } = await import("next/server");
  const res = await GET(new NextRequest("http://localhost/api/config"));
  assert.match(res.headers.get("set-cookie")!, /Max-Age=31536000/i);
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  const { trip: made } = await generate(cookie, family());
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(72 * 3_600_000);
  await session(); // 다른 요청이 오래된 세션을 메모리에서 내린다.
  const next = await revise(made, cookie, "lock", { placeId: ids(made)[0] });
  assert.deepEqual(next.lockedPlaceIds, [ids(made)[0]]);
  assert.equal((await config(cookie)).history.length, 2);
});

test("파일에 키와 쿠키 값이 없고, 이름에 쿠키와 일정 ID가 없다", async () => {
  const key = "sk-ant-storage-0123456789abcdefghij";
  const tour = "tour+key/0123456789==";
  Object.assign(process.env, { ANTHROPIC_API_KEY: key, TOUR_API_KEY: tour });
  const cookie = await session();
  const { trip: made } = await generate(
    cookie,
    family({ notes: `실내 위주 ${key} ${tour}` }),
  );
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.TOUR_API_KEY;
  assert.equal(files().length, 1);
  const [file] = files();
  const text = readFileSync(file, "utf8");
  const id = cookie.split("=")[1];
  assert.equal(JSON.parse(text).version, 1);
  for (const secret of [key, tour, id]) assert.ok(!text.includes(secret));
  for (const value of [id, made.threadId]) assert.ok(!file.includes(value));
});

test("TC12 다른 세션과 조작한 경로로는 열고 바꾸고 지울 수 없다", async () => {
  const mine = await session();
  const { trip: made } = await generate(mine, family());
  const other = await session();
  await generate(other, family());
  forget();
  const change = edit(made, "chat", { message: "둘째 날 실내" });
  assert.equal((await get("travel/" + made.threadId, other)).status, 404);
  assert.equal((await get("workflow/" + made.runId, other)).status, 404);
  assert.equal((await post("chat", change, other)).status, 404);
  assert.equal((await remove("travel/" + made.threadId, other)).status, 404);
  const name = path.relative(folder, files()[0]).replaceAll("\\", "/");
  for (const bad of ["..%2F..%2F" + name, "%2e%2e%5c" + name, "constructor"])
    for (const call of [get, remove])
      assert.equal((await call("travel/" + bad, other)).status, 404, bad);
  assert.equal((await get("travel/x", "tripmate=../../" + name)).status, 404);
  assert.equal(files().length, 2);
  assert.equal((await get("travel/" + made.threadId, mine)).status, 200);
});

test("깨진 파일은 지우지 않고 알리며, 나머지 일정은 그대로 쓴다", async () => {
  const cookie = await session();
  const { trip: good } = await generate(cookie, family());
  const [healthy] = files();
  const { trip: bad } = await generate(cookie, family());
  const broken = files().find((f) => f !== healthy)!;
  const saved = readFileSync(broken, "utf8");
  const change = (
    edit: (data: {
      version: number;
      threadId: string;
      committed: {
        locks: unknown;
        itinerary: { visits: { cost: unknown }[] }[];
      };
    }) => void,
  ) => {
    const data = JSON.parse(saved);
    edit(data);
    return JSON.stringify(data);
  };
  for (const [name, text] of [
    ["잘린 파일", saved.slice(0, saved.length / 2)],
    ["빈 파일", ""],
    ["다른 버전", change((d) => (d.version = 2))],
    ["틀린 상태", change((d) => (d.committed.locks = "att-001"))],
    [
      "틀린 비용",
      change((d) => (d.committed.itinerary[0].visits[0].cost = "0")),
    ],
    ["남의 ID", change((d) => (d.threadId = good.threadId))],
  ] as const) {
    writeFileSync(broken, text);
    forget();
    const { history, storageWarnings } = await config(cookie);
    assert.deepEqual(
      history.map((h) => h.threadId),
      [good.threadId],
      name,
    );
    assert.equal(storageWarnings.length, 1, name);
    assert.ok(storageWarnings[0].includes(path.basename(broken)), name);
    assert.ok(!storageWarnings[0].includes(root), "내부 경로는 숨긴다");
    const res = await get("travel/" + bad.threadId, cookie);
    assert.equal(res.status, 500, name);
    assert.match((await res.json()).error, /읽지 못했습니다/);
    const message = edit(bad, "chat", { message: "둘째 날 실내" });
    assert.equal((await post("chat", message, cookie)).status, 500, name);
    assert.equal(readFileSync(broken, "utf8"), text, "파일을 보존한다");
  }
  assert.equal((await get("travel/" + good.threadId, cookie)).status, 200);
  // 파일을 되돌리면 서버를 다시 켜지 않아도 돌아온다.
  writeFileSync(broken, saved);
  const fixed = await config(cookie);
  assert.deepEqual(fixed.storageWarnings, []);
  assert.equal(fixed.history.length, 2);
});

test("저장 중에 꺼져 남은 임시 파일은 이전 일정을 해치지 않는다", async () => {
  const cookie = await session();
  const { trip: made } = await generate(cookie, family());
  const [file] = files();
  writeFileSync(file + ".tmp", '{"version":1,');
  forget();
  assert.deepEqual(await open(made, cookie), made);
  assert.deepEqual((await config(cookie)).storageWarnings, []);
  await revise(made, cookie, "lock", { placeId: ids(made)[0] });
  assert.deepEqual(files(), [file]);
});

test("일정이 25건을 넘어도 목록에 모두 남고, 오래된 실행은 로그만 줄인다", async () => {
  const cookie = await session();
  const { trip: made } = await generate(cookie, family());
  const place = ids(made)[0];
  for (let i = 0; i < 30; i++)
    await revise(made, cookie, i % 2 ? "unlock" : "lock", { placeId: place });
  await generate(cookie, family());
  forget();
  const { history } = await config(cookie);
  assert.equal(history.length, 32);
  assert.equal(new Set(history.map((h) => h.threadId)).size, 2);
  for (const { savedAt } of history)
    assert.equal(new Date(savedAt).toISOString(), savedAt);
  assert.equal(history.at(-1)!.runId, made.runId);
  assert.equal(history.at(-1)!.hasLogs, false);
  assert.equal(history[1].hasLogs, true);
  const res = await get("workflow/" + made.runId, cookie);
  const oldest = (await res.json()) as Trip;
  assert.deepEqual(oldest.itinerary, made.itinerary);
  assert.deepEqual(oldest.budgetSummary, made.budgetSummary);
  assert.deepEqual([oldest.executionLogs, oldest.search.raw], [[], []]);
  const latest = await open(made, cookie);
  assert.ok(latest.executionLogs.length && latest.search.raw.length);
});

test("일정 하나를 지우면 파일과 이력이 사라지고 다른 일정은 남는다", async () => {
  const cookie = await session();
  const { trip: a } = await generate(cookie, family());
  const [file] = files();
  const { trip: b } = await generate(cookie, family());
  writeFileSync(file + ".tmp", "{}");
  const target = "travel/" + a.threadId;
  const foreign = { origin: "http://evil.example", host: "localhost" };
  assert.equal((await remove(target, cookie, foreign)).status, 403);
  assert.equal((await remove(target, cookie, { origin: "null" })).status, 403);
  const res = await remove(target, cookie);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.ok(!existsSync(file) && !existsSync(file + ".tmp"));
  assert.equal((await get(target, cookie)).status, 404);
  assert.equal((await get("workflow/" + a.runId, cookie)).status, 404);
  assert.equal((await remove(target, cookie)).status, 404);
  assert.equal((await remove("config", cookie)).status, 404);
  forget();
  const { history } = await config(cookie);
  assert.deepEqual(
    history.map((h) => h.threadId),
    [b.threadId],
  );
});

test("실행 중에는 지울 수 없다", async () => {
  const cookie = await session();
  const { trip: made } = await generate(cookie, family());
  const change = edit(made, "chat", { message: "둘째 날 실내" });
  const running = await post("chat", change, cookie);
  assert.equal((await remove("travel/" + made.threadId, cookie)).status, 409);
  assert.equal((await ndjson(running)).at(-1)!.type, "result");
  assert.equal((await remove("travel/" + made.threadId, cookie)).status, 200);
});

test("저장에 실패해도 결과를 보여 주고 알리며, 이어서 고치고 나중에 다시 저장한다", async (t) => {
  // 폴더가 있어야 할 자리에 파일을 두어 실제 쓰기 실패를 만든다.
  mkdirSync(folder);
  const trips = path.join(folder, "trips");
  writeFileSync(trips, "");
  const cookie = await session();
  const { trip: made } = await generate(cookie, family());
  assert.ok(made.isValid);
  assert.match(made.finalResponse, /저장하지 못했습니다/);
  assert.doesNotMatch(made.finalResponse, /tripmate-storage|EEXIST|ENOTDIR/);
  assert.match((await open(made, cookie)).finalResponse, /저장하지 못했습니다/);
  const failed = await config(cookie);
  assert.equal(failed.history.length, 1);
  assert.match(failed.storageWarnings[0], /저장하지 못했습니다/);
  // 저장하지 못한 일정은 24시간이 지나도 메모리에서 내리지 않는다.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(72 * 3_600_000);
  await session();
  const place = ids(made)[0];
  const locked = await revise(made, cookie, "lock", { placeId: place });
  assert.deepEqual(locked.lockedPlaceIds, [place]);
  rmSync(trips);
  assert.deepEqual((await config(cookie)).storageWarnings, []);
  forget();
  const again = await open(made, cookie);
  assert.deepEqual(again.lockedPlaceIds, [place]);
  assert.doesNotMatch(again.finalResponse, /저장하지 못했습니다/);
});

test("저장 폴더를 읽을 수 없으면 쿠키를 새 세션으로 덮어쓰지 않는다", async (t) => {
  const cookie = await session();
  await generate(cookie, family());
  forget();
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const denied = t.mock.method(fs, "statSync", () => {
    throw Object.assign(new Error("denied " + folder), { code: "EACCES" });
  });
  syncBuiltinESMExports();
  const res = await get("config", cookie);
  denied.mock.restore();
  syncBuiltinESMExports();
  assert.equal(res.status, 500);
  assert.equal(res.headers.get("set-cookie"), null);
  assert.ok(!(await res.text()).includes(folder));
  assert.equal((await config(cookie)).history.length, 1);
});

test("장소 자료에서 사라진 장소도 열고, 수정하면 안내한다", async () => {
  const cookie = await session();
  const { trip: made } = await generate(cookie, family());
  const gone = made.itinerary[0].visits[0].place;
  const [file] = files();
  writeFileSync(
    file,
    readFileSync(file, "utf8").replaceAll(gone.id, "tour-126438"),
  );
  forget();
  const opened = await open(made, cookie);
  assert.equal(opened.itinerary[0].visits[0].place.name, gone.name);
  const act = (action: string, placeId?: string, message = "") =>
    revise(made, cookie, action, { placeId, message });
  const locked = await act("lock", "tour-126438");
  assert.ok(locked.isValid, locked.finalResponse);
  const notice = locked.finalResponse
    .split("\n")
    .find((line) => line.includes("장소 자료에 없"));
  assert.ok(notice?.includes(gone.name), locked.finalResponse);
  const chat = edit(made, "chat", { message: "둘째 날 실내" });
  const planned = (await trip("chat", chat, cookie)).trip;
  assert.ok(planned.isValid && ids(planned, 1).includes("tour-126438"));
  const replaced = await act("replace", "tour-126438");
  assert.ok(replaced.isValid && !ids(replaced).includes("tour-126438"));
  assert.doesNotMatch(replaced.finalResponse, /장소 자료에 없/);
});
