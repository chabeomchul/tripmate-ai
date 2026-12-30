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
  /** undefined면 busy를 보내지 않는 이전 서버 */
  busy: undefined as boolean | undefined,
  warnings: undefined as string[] | undefined,
  /** 설정 응답을 만든 직후에 부른다. */
  onConfig: () => {},
  trips: new Map<string, Trip>(),
  posts: [] as string[],
  post: (() => new Response()) as (
    path: string,
  ) => Response | Promise<Response>,
  /** 삭제 요청의 응답. 기본은 실제로 지운다. */
  remove: null as null | ((threadId: string) => Response | Promise<Response>),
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
/**
 * 지금부터 n번째 설정 응답이 나간 직후에 실행한다. 실제 시간 대신 확인 횟수를 기준으로 삼아
 * PC가 잠시 멈춰도 순서가 바뀌지 않는다.
 */
const afterChecks = (n: number, action: () => void) => {
  let count = 0;
  server.onConfig = () => {
    if (++count === n) action();
  };
};
const erase = (threadId: string) => {
  server.trips.delete(threadId);
  server.history = server.history.filter((h) => h.threadId !== threadId);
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
  Object.assign(recovery, { intervalMs: 1, limitMs: 60_000 });
  Object.assign(server, {
    history: [],
    busy: undefined,
    warnings: undefined,
    onConfig: () => {},
    trips: new Map(),
    posts: [],
    remove: null,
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
    if (init?.method === "DELETE") {
      const threadId = path.replace("travel/", "");
      if (server.remove) return server.remove(threadId);
      erase(threadId);
      return json({ ok: true });
    }
    const custom = server.get?.(path);
    if (custom) return custom;
    if (path === "config") {
      const res = json({
        ...store.getState().config,
        busy: server.busy,
        storageWarnings: server.warnings,
        history: server.history,
      });
      server.onConfig();
      return res;
    }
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
    afterChecks(2, () => save(makeTrip("t1", "r1")));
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
  recovery.limitMs = 0;
  server.post = () => lines(logEvent("r1"));
  server.get = () => Promise.reject(new TypeError("network"));
  await store.getState().revise("delete", { place });
  await store.getState().retry();
  assert.equal(store.getState().run.status, "error");
  assert.equal(server.posts.length, 1);
});

test("확인 후 다시 보냈는데 아직 실행 중(409)이면 결과를 계속 기다린다", async () => {
  recovery.limitMs = 0;
  server.post = () => lines(logEvent("r1"));
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().run.status, "error");
  recovery.limitMs = 60_000;
  server.post = () => {
    afterChecks(2, () => save(makeTrip("t1", "r1")));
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
  server.post = () => lines(logEvent("r1"));
  const waiting = new Promise<void>((resolve) => afterChecks(2, resolve));
  const pending = store.getState().revise("delete", { place });
  await waiting;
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

/** 실제 서버처럼 결과를 저장한 뒤에 busy를 끈다. trip이 없으면 실패한 실행이다. */
const settleRun = (trip?: Trip) => {
  if (trip) save(trip);
  server.busy = false;
};
const startAndDrop = () => {
  server.busy = true;
  return lines(logEvent("r1"));
};

test("busy: 실행이 실패했으면 기다리지 않고 알리고 재시도는 바로 보낸다", async () => {
  server.post = () => {
    afterChecks(2, () => settleRun());
    return startAndDrop();
  };
  await store.getState().revise("delete", { place });
  const { run } = store.getState();
  assert.match(run.error ?? "", /서버에서 실행이 실패했습니다/);
  assert.equal(run.pending, undefined);
  server.post = () => lines({ type: "result", trip: makeTrip("t1", "r2") });
  await store.getState().retry();
  assert.equal(server.posts.length, 2);
  assert.equal(store.getState().trip?.runId, "r2");
});

test("busy: 재시도할 때 아직 실행 중이면 보내지 않고 결과를 기다린다", async () => {
  recovery.limitMs = 0;
  server.post = startAndDrop;
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().run.status, "error");
  afterChecks(2, () => settleRun(makeTrip("t1", "r1")));
  recovery.limitMs = 60_000;
  await store.getState().retry();
  assert.equal(store.getState().trip?.runId, "r1");
  assert.equal(server.posts.length, 1);
});

test("busy: 확인 응답이 나간 직후 실행이 끝나도 두 번 보내지 않는다", async () => {
  recovery.limitMs = 0;
  server.post = startAndDrop;
  await store.getState().revise("delete", { place });
  let checks = 0;
  server.get = (path) => {
    if (path !== "config" || checks++) return null;
    const seen = json({
      ...store.getState().config,
      busy: true,
      history: [...server.history],
    });
    settleRun(makeTrip("t1", "r1"));
    return Promise.resolve(seen);
  };
  recovery.limitMs = 60_000;
  await store.getState().retry();
  assert.equal(store.getState().trip?.runId, "r1");
  assert.equal(server.posts.length, 1);
});

test("busy: 요청 전에 출발한 설정 응답으로 실패를 판단하지 않는다", async () => {
  const old = json({
    ...store.getState().config,
    busy: false,
    history: [...server.history],
  });
  let release: (r: Response) => void = () => {};
  let first = true;
  server.get = (path) => {
    if (path !== "config" || !first) return null;
    first = false;
    return new Promise((resolve) => (release = resolve));
  };
  const loading = store.getState().loadConfig();
  server.post = () => {
    release(old);
    afterChecks(2, () => settleRun(makeTrip("t1", "r1")));
    return startAndDrop();
  };
  await store.getState().revise("delete", { place });
  await loading;
  assert.equal(store.getState().run.status, "success");
  assert.equal(store.getState().trip?.runId, "r1");
});

test("busy: 옛 history와 꺼진 busy가 섞인 응답을 실패로 판단하지 않는다", async () => {
  // 다른 인스턴스가 history를 읽은 직후 실행이 저장되고 busy가 꺼진 상황
  let checks = 0;
  server.get = (path) => {
    if (path !== "config" || checks++) return null;
    const history = [...server.history];
    settleRun(makeTrip("t1", "r1"));
    return Promise.resolve(
      json({ ...store.getState().config, busy: server.busy, history }),
    );
  };
  server.post = startAndDrop;
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().run.status, "success");
  assert.equal(store.getState().trip?.runId, "r1");
  assert.equal(server.posts.length, 1);
});

test("busy: 서버 앞단의 504는 실패가 아니라 결과를 모르는 상태로 본다", async () => {
  server.busy = true;
  server.post = () => {
    afterChecks(2, () => settleRun(makeTrip("t1", "r1")));
    return new Response("FUNCTION_INVOCATION_TIMEOUT", { status: 504 });
  };
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().trip?.runId, "r1");
  assert.equal(server.posts.length, 1);
});

test("busy: 로그 없이 끊긴 수정은 처리되지 않았다고 알리고 재시도 전에 다시 확인한다", async () => {
  server.busy = false;
  server.post = () => Promise.reject(new TypeError("network"));
  await store.getState().revise("delete", { place });
  assert.match(store.getState().run.error ?? "", /처리되지 않았습니다/);
  save(makeTrip("t1", "r1"));
  await store.getState().retry();
  assert.equal(store.getState().trip?.runId, "r1");
  assert.equal(server.posts.length, 1);
});

test("한도를 넘긴 채 깨어나도 그사이 저장된 결과를 한 번은 확인한다", async () => {
  recovery.limitMs = 20;
  server.post = startAndDrop;
  afterChecks(1, () => {
    // 첫 확인 직후 PC가 한도보다 오래 멈춘 상황
    const start = Date.now();
    while (Date.now() - start < 40);
    settleRun(makeTrip("t1", "r1"));
  });
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().trip?.runId, "r1");
});

/** 설정 응답은 요청받은 순간의 목록으로 만들고, 화면에 닿는 순서는 테스트가 정한다. */
function holdConfigs() {
  const releases: (() => void)[] = [];
  server.get = (path) => {
    if (path !== "config") return null;
    const res = json({ ...store.getState().config, history: server.history });
    return new Promise((resolve) => releases.push(() => resolve(res)));
  };
  return releases;
}

test("이어서 고치면 앞 실행의 늦은 설정 응답이 새 목록을 덮지 않는다", async () => {
  const releases = holdConfigs();
  const revise = async (runId: string) => {
    server.post = () => {
      const trip = makeTrip("t1", runId);
      save(trip);
      return lines({ type: "result", trip });
    };
    const done = store.getState().revise("delete", { place });
    while (store.getState().trip?.runId !== runId)
      await new Promise((resolve) => setImmediate(resolve));
    return { done };
  };
  const first = await revise("r1");
  const second = await revise("r2");
  // 나중 요청의 응답이 먼저, 앞 요청의 응답이 나중에 도착한다.
  releases.at(-1)!();
  await second.done;
  releases[0]();
  await first.done;
  assert.equal(store.getState().config?.history[0].runId, "r2");
});

const ids = () => store.getState().config?.history.map((h) => h.threadId) ?? [];

test("삭제: 보고 있던 일정이면 화면과 대화를 비우고 조건은 남긴다", async () => {
  await store.getState().openThread("t1");
  save(makeTrip("t2", "r2"));
  await store.getState().loadConfig();
  assert.equal(await store.getState().deleteThread("t1"), null);
  const s = store.getState();
  assert.deepEqual([s.trip, s.tripDeleted, s.run.status], [null, true, "idle"]);
  assert.deepEqual(s.messages, []);
  assert.equal(s.draft.startDate, preferences.startDate);
  assert.deepEqual(ids(), ["t2"]);
  // 다른 일정을 열면 삭제 안내를 거둔다.
  await s.openThread("t2");
  assert.equal(store.getState().tripDeleted, false);
});

test("삭제: 다른 일정을 지우면 보던 일정은 그대로다", async () => {
  save(makeTrip("t2", "r2"));
  await store.getState().loadConfig();
  assert.equal(await store.getState().deleteThread("t2"), null);
  assert.equal(store.getState().trip?.threadId, "t1");
  assert.equal(store.getState().tripDeleted, false);
  assert.deepEqual(ids(), ["t1"]);
});

test("삭제: 거절, 오류, 만료된 세션에서는 일정을 지키고 이유를 알린다", async () => {
  server.remove = () => json({ error: "실행 중" }, 409);
  assert.match((await store.getState().deleteThread("t1"))!, /끝난 뒤/);
  server.remove = () => json({ error: "저장 오류" }, 500);
  assert.equal(await store.getState().deleteThread("t1"), "저장 오류");
  assert.deepEqual(ids(), ["t1"]);
  server.remove = () => {
    server.history = [];
    return json({ error: "세션 만료" }, 401);
  };
  assert.equal(await store.getState().deleteThread("t1"), "세션 만료");
  assert.equal(store.getState().trip?.threadId, "t1");
});

test("삭제: 이미 없거나 응답이 끊겨도 실제로 사라졌으면 화면에서 치운다", async () => {
  server.remove = (id) => {
    erase(id);
    return json({ error: "없음" }, 404);
  };
  assert.equal(await store.getState().deleteThread("t1"), null);
  assert.equal(store.getState().trip, null);

  save(makeTrip("t2", "r2"));
  await store.getState().openThread("t2");
  // 서버에 닿지 않았으면 목록에 남아 있으므로 실패로 알린다.
  server.remove = () => Promise.reject(new TypeError("offline"));
  assert.ok(await store.getState().deleteThread("t2"));
  assert.equal(store.getState().trip?.threadId, "t2");
  server.remove = (id) => {
    erase(id);
    return Promise.reject(new TypeError("offline"));
  };
  assert.equal(await store.getState().deleteThread("t2"), null);
  assert.equal(store.getState().trip, null);
});

test("삭제: 기다리는 동안 그 일정을 고치거나 열어도 되살아나지 않는다", async () => {
  save(makeTrip("t2", "r2"));
  await store.getState().openThread("t2");
  let answer: (r: Response) => void = () => {};
  server.remove = () => new Promise((resolve) => (answer = resolve));
  let opened: (r: Response) => void = () => {};
  server.get = (path) =>
    path === "travel/t1" ? new Promise((resolve) => (opened = resolve)) : null;
  const opening = store.getState().openThread("t1");
  const deleting = store.getState().deleteThread("t1");
  answer(json({ ok: true }));
  assert.equal(await deleting, null);
  opened(json(makeTrip("t1", "r0")));
  await opening;
  assert.equal(store.getState().trip?.threadId, "t2");

  const second = store.getState().deleteThread("t2");
  await store.getState().revise("delete", { place });
  assert.deepEqual(server.posts, []);
  answer(json({ ok: true }));
  await second;
  assert.equal(store.getState().trip, null);
});

test("삭제: 실행 중에는 요청을 보내지 않는다", async () => {
  store.setState({ run: { status: "streaming", logs: [] } });
  server.remove = () => assert.fail("요청을 보내면 안 된다");
  assert.match((await store.getState().deleteThread("t1"))!, /끝난 뒤/);
});

test("삭제: 저장하지 못했던 일정을 지우면 저장 안내도 거둔다", async () => {
  server.warnings = ["저장하지 못했습니다."];
  await store.getState().loadConfig();
  assert.deepEqual(store.getState().config?.storageWarnings, server.warnings);
  server.remove = (id) => {
    erase(id);
    server.warnings = [];
    return json({ ok: true });
  };
  assert.equal(await store.getState().deleteThread("t1"), null);
  assert.deepEqual(store.getState().config?.storageWarnings, []);
  assert.deepEqual(ids(), []);
});

const loginNeeded = () => json({ error: "로그인", loginRequired: true }, 401);

test("로그인 만료: 일정과 쓰던 글을 지키고 다시 로그인하면 재시도할 수 있다", async () => {
  store.getState().setChatText("쓰던 글");
  server.post = loginNeeded;
  await store.getState().revise("delete", { place });
  const s = store.getState();
  assert.equal(s.loginRequired, true);
  assert.equal(s.trip?.runId, "r0");
  assert.equal(s.run.threadLost, false);
  assert.match(s.run.error ?? "", /다시 로그인/);
  server.post = (path) =>
    path === "login"
      ? json({ ok: true, user: "kim" })
      : lines({ type: "result", trip: makeTrip("t1", "r1") });
  store.setState({ config: { ...s.config!, user: "kim" } });
  await store.getState().login("kim", "fake");
  assert.equal(store.getState().loginRequired, false);
  assert.equal(store.getState().chatText, "쓰던 글");
  await store.getState().retry();
  assert.equal(store.getState().trip?.runId, "r1");
});

test("로그인 만료: 끊긴 수정의 결과를 확인하다 만료돼도 단서를 남긴다", async () => {
  server.busy = true;
  server.post = () => {
    server.get = () => Promise.resolve(loginNeeded());
    return lines(logEvent("r1"));
  };
  await store.getState().revise("delete", { place });
  assert.equal(store.getState().run.pending?.runId, "r1");
  server.get = null;
  settleRun(makeTrip("t1", "r1"));
  await store.getState().retry();
  assert.equal(store.getState().trip?.runId, "r1");
  assert.equal(server.posts.length, 1);
});

test("다른 ID: 앞 사람의 일정과 늦게 온 결과를 보여 주지 않는다", async () => {
  store.setState({ config: { ...store.getState().config!, user: "kim" } });
  let finish: (r: Response) => void = () => {};
  server.post = () => new Promise((resolve) => (finish = resolve));
  const run = store.getState().generate();
  // 다른 탭에서 ID를 바꾼 뒤 설정을 다시 받은 상황
  server.get = (path) =>
    path === "config"
      ? Promise.resolve(
          json({ ...store.getState().config, user: "lee", history: [] }),
        )
      : null;
  await store.getState().loadConfig();
  assert.equal(store.getState().trip, null);
  finish(lines({ type: "result", trip: makeTrip("t2", "g1") }));
  await run;
  assert.equal(store.getState().trip, null);
  assert.equal(store.getState().run.status, "idle");
});

test("로그아웃: 실패하면 일정을 지키고, 이미 만료됐으면 로그아웃된 것으로 본다", async () => {
  server.post = () => json({ error: "오류" }, 500);
  assert.equal(await store.getState().logout(), "오류");
  assert.equal(store.getState().trip?.runId, "r0");
  server.post = loginNeeded;
  assert.equal(await store.getState().logout(), null);
  const { trip, config, messages, loginRequired } = store.getState();
  assert.deepEqual(
    [trip, config, messages, loginRequired],
    [null, null, [], false],
  );
});

test("삭제: 지우기 전에 보낸 설정 응답이 늦게 와도 지운 일정이 돌아오지 않는다", async () => {
  const releases = holdConfigs();
  // 화면이 아직 모르는 일정이 늦은 응답에만 들어 있다. 응답을 버려도 목록에서 빠지면 안 된다.
  save(makeTrip("t2", "r2"));
  const late = store.getState().loadConfig();
  server.get = null;
  assert.equal(await store.getState().deleteThread("t1"), null);
  releases[0]();
  await late;
  assert.deepEqual(ids(), ["t2"]);
});

test("로그아웃: 그 전에 보낸 설정 응답이 늦게 와도 앞 사람의 목록을 보이지 않는다", async () => {
  store.setState({ config: { ...store.getState().config!, user: "kim" } });
  const releases = holdConfigs();
  const late = store.getState().loadConfig();
  server.post = () => json({ ok: true });
  assert.equal(await store.getState().logout(), null);
  releases[0]();
  await late;
  assert.equal(store.getState().config, null);
  // 다음 사람의 첫 설정은 정상으로 받는다.
  server.post = () => json({ ok: true, user: "lee" });
  server.get = (path) =>
    path === "config"
      ? Promise.resolve(json({ configured: true, user: "lee", history: [] }))
      : null;
  await store.getState().login("lee", "fake");
  assert.equal(store.getState().config?.user, "lee");
});

test("다른 ID로 로그인: 앞 사람의 늦은 설정 응답이 먼저 와도 보이지 않는다", async () => {
  store.setState({ config: { ...store.getState().config!, user: "kim" } });
  const releases = holdConfigs();
  const late = store.getState().loadConfig();
  server.post = () => json({ ok: true, user: "lee" });
  const login = store.getState().login("lee", "fake");
  while (releases.length < 2)
    await new Promise((resolve) => setImmediate(resolve));
  releases[0]();
  await late;
  assert.equal(store.getState().config, null);
  releases[1]();
  await login;
  assert.notEqual(store.getState().config, null);
});

test("삭제와 로그아웃이 실패하면 그 전에 보낸 설정 응답을 그대로 쓴다", async () => {
  const releases = holdConfigs();
  save(makeTrip("t2", "r2"));
  const late = store.getState().loadConfig();
  server.remove = () => json({ error: "실행 중" }, 409);
  server.post = () => json({ error: "오류" }, 500);
  assert.notEqual(await store.getState().deleteThread("t1"), null);
  assert.equal(await store.getState().logout(), "오류");
  releases[0]();
  await late;
  assert.deepEqual(ids(), ["t2", "t1"]);
});
