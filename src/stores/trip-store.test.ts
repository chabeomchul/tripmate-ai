import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { defaults, type Place, type Trip } from "@/types";
import { recovery, useTripStore } from "./trip-store";

const store = useTripStore;
const initial = store.getState();
const realFetch = globalThis.fetch;
const realPolicy = { ...recovery };

const preferences = {
  ...defaults,
  startDate: "2027-01-01",
  endDate: "2027-01-02",
};
const makeTrip = (threadId: string, runId: string) =>
  ({
    threadId,
    runId,
    preferences,
    finalResponse: runId,
    executionLogs: [],
  }) as unknown as Trip;
const place = { id: "p1", name: "장소" } as Place;

type History = { runId: string; threadId: string; title: string }[];
/** 화면이 보는 만큼만 흉내 낸 서버. posts에는 실제로 보낸 변경 요청이 쌓인다. */
const server = {
  history: [] as History,
  trips: new Map<string, Trip>(),
  posts: [] as string[],
  post: (() => new Response()) as (
    path: string,
  ) => Response | Promise<Response>,
  get: null as null | ((path: string) => Promise<Response> | null),
};
const save = (trip: Trip) => {
  server.trips.set(trip.threadId, trip);
  server.history.unshift({
    runId: trip.runId,
    threadId: trip.threadId,
    title: "",
  });
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const lines = (...events: unknown[]) =>
  new Response(events.map((e) => JSON.stringify(e) + "\n").join(""));
const logEvent = (runId: string) => ({
  type: "log",
  log: {
    runId,
    nodeExecutionId: "1",
    nodeName: "parseRequest",
    status: "running",
    startedAt: "2027-01-01T00:00:00Z",
    retryCount: 0,
  },
});

beforeEach(() => {
  Object.assign(recovery, { intervalMs: 2, limitMs: 60 });
  Object.assign(server, {
    history: [],
    trips: new Map(),
    posts: [],
    get: null,
  });
  save(makeTrip("t1", "r0"));
  store.setState(
    {
      ...initial,
      trip: server.trips.get("t1")!,
      config: {
        mock: true,
        mockSearch: true,
        provider: "mock",
        debug: false,
        configured: true,
        model: "Mock",
        embedding: "Mock",
        history: [...server.history],
      },
    },
    true,
  );
  globalThis.fetch = async (input, init) => {
    const path = String(input).replace("/api/", "");
    if (init?.method === "POST") {
      server.posts.push(path);
      return server.post(path);
    }
    const custom = server.get?.(path);
    if (custom) return custom;
    if (path === "config")
      return json({ ...store.getState().config, history: server.history });
    const trip = server.trips.get(path.replace("travel/", ""));
    return trip ? json(trip) : json({ error: "없음" }, 404);
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(recovery, realPolicy);
});

test("끊긴 뒤 서버에서 완료된 변경은 다시 보내지 않고 복구한다", async () => {
  server.post = () => {
    setTimeout(() => save(makeTrip("t1", "r1")), 10);
    return lines(logEvent("r1"));
  };
  await store.getState().revise("delete", { place });
  const s = store.getState();
  assert.equal(s.run.status, "success");
  assert.equal(s.trip?.runId, "r1");
  assert.equal(server.posts.length, 1);
  assert.deepEqual(
    s.messages.map((m) => m.role),
    ["user", "assistant"],
  );
});

test("끊긴 새 일정도 runId로 찾아 복구한다", async () => {
  server.post = () => {
    save(makeTrip("t2", "g1"));
    return lines(logEvent("g1"));
  };
  await store.getState().generate();
  assert.equal(store.getState().trip?.threadId, "t2");
  assert.equal(server.posts.length, 1);
});

test("로그를 받기 전에 끊겨도 재시도는 보내기 전에 완료 여부를 확인한다", async () => {
  server.post = () => Promise.reject(new TypeError("network"));
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().run.status, "error");
  save(makeTrip("t1", "r1"));
  await store.getState().retry();
  assert.equal(store.getState().trip?.runId, "r1");
  assert.equal(server.posts.length, 1);
});

test("확인 중 네트워크가 죽어 있으면 재시도해도 변경을 보내지 않는다", async () => {
  server.post = () => lines(logEvent("r1"));
  server.get = () => Promise.reject(new TypeError("network"));
  await store.getState().revise("delete", { place });
  await store.getState().retry();
  assert.equal(store.getState().run.status, "error");
  assert.equal(server.posts.length, 1);
});

test("확인 후 다시 보냈는데 아직 실행 중(409)이면 결과를 계속 기다린다", async () => {
  server.post = () => lines(logEvent("r1"));
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().run.status, "error");
  server.post = () => {
    setTimeout(() => save(makeTrip("t1", "r1")), 10);
    return json({ error: "진행 중인 요청을 기다려 주세요." }, 409);
  };
  await store.getState().retry();
  assert.equal(store.getState().run.status, "success");
  assert.equal(store.getState().trip?.runId, "r1");
});

test("서버가 실패를 알린 요청은 확인 없이 다시 보낸다", async () => {
  server.post = () => lines(logEvent("r1"), { type: "error", error: "실패" });
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().run.error, "실패");
  server.post = () => lines({ type: "result", trip: makeTrip("t1", "r2") });
  await store.getState().retry();
  assert.equal(store.getState().trip?.runId, "r2");
  assert.equal(server.posts.length, 2);
});

test("기다리기를 멈추면 늦게 찾은 결과가 화면을 덮지 않는다", async () => {
  recovery.limitMs = 1000;
  server.post = () => lines(logEvent("r1"));
  const pending = store.getState().revise("delete", { place });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(store.getState().run.recovering, true);
  store.getState().stopWaiting();
  save(makeTrip("t1", "r1"));
  await pending;
  assert.equal(store.getState().run.status, "error");
  assert.equal(store.getState().trip?.runId, "r0");
});

test("세션이 사라진 수정은 재전송 대신 같은 조건으로 새로 만든다", async () => {
  server.post = () => json({ error: "세션이 만료되었습니다." }, 401);
  await store.getState().revise("lock", { place });
  assert.equal(store.getState().run.threadLost, true);
  await store.getState().retry();
  assert.equal(server.posts.length, 1);
  store.getState().setDraft({ budget: 1 });
  server.post = () => lines({ type: "result", trip: makeTrip("t2", "g1") });
  await store.getState().regenerate();
  assert.deepEqual(server.posts, ["travel/revise", "travel/generate"]);
  assert.equal(store.getState().draft.budget, preferences.budget);
  assert.equal(store.getState().trip?.threadId, "t2");
});

test("세션이 만료된 새 일정 요청은 그대로 재시도할 수 있다", async () => {
  server.post = () => json({ error: "세션이 만료되었습니다." }, 401);
  await store.getState().generate();
  assert.ok(!store.getState().run.threadLost);
  server.post = () => lines({ type: "result", trip: makeTrip("t2", "g1") });
  await store.getState().retry();
  assert.equal(store.getState().trip?.threadId, "t2");
});

test("늦게 온 지난 일정은 새 실행이나 나중에 누른 일정을 덮지 않는다", async () => {
  const waiting = new Map<string, (r: Response) => void>();
  server.get = (path) =>
    path.startsWith("travel/")
      ? new Promise((resolve) => waiting.set(path, resolve))
      : null;
  const a = store.getState().openThread("a");
  const b = store.getState().openThread("b");
  waiting.get("travel/b")!(json(makeTrip("b", "rb")));
  await b;
  waiting.get("travel/a")!(json(makeTrip("a", "ra")));
  await a;
  assert.equal(store.getState().trip?.threadId, "b");

  const late = store.getState().openThread("a");
  let finish: (r: Response) => void = () => {};
  server.post = () => new Promise((resolve) => (finish = resolve));
  const run = store.getState().generate();
  waiting.get("travel/a")!(json(makeTrip("a", "ra")));
  await late;
  assert.equal(store.getState().run.status, "streaming");
  finish(lines({ type: "result", trip: makeTrip("t2", "g1") }));
  await run;
  assert.equal(store.getState().trip?.threadId, "t2");
});
