// 저장소가 Redis일 때: 메모리를 공유하지 않는 두 프로세스가 같은 일정을 쓰는지 확인한다.
// 저장소는 가짜 서버(fake-redis.ts), LLM은 응답하지 않는 로컬 서버다. 외부 호출은 없다.
import { fork, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Trip } from "../src/types";
import { fakeRedis, type FakeRedis } from "./fake-redis";
import { family } from "./helpers";
import type { Call } from "./redis-instance";

let redis: FakeRedis;
let llm: Server;
let llmRequests = 0;
const folder = mkdtempSync(path.join(tmpdir(), "tripmate-redis-"));
const localData = path.join(process.cwd(), ".data");
const hadLocalData = existsSync(localData);

before(async () => {
  redis = await fakeRedis();
  // 응답하지 않는 LLM. 실행을 원하는 만큼 "진행 중"으로 붙잡아 둔다.
  llm = createServer((req) => {
    llmRequests++;
    req.resume();
  });
  await new Promise<void>((done) => llm.listen(0, "127.0.0.1", done));
});
after(async () => {
  llm.closeAllConnections();
  llm.close();
  await redis.close();
  rmSync(folder, { recursive: true, force: true });
});
beforeEach(() => {
  redis.reset();
  llmRequests = 0;
});

/** 부모의 저장소·키·설정 값을 물려주지 않는다. 실제 저장소나 API에 닿으면 안 된다. */
function environment(extra: Record<string, string>) {
  const env = {} as NodeJS.ProcessEnv;
  for (const [name, value] of Object.entries(process.env))
    if (
      !/^(KV_|UPSTASH_|LOGIN_|VERCEL|OPENAI_|ANTHROPIC_|TOUR_|ENABLE_)|^(LLM|EMBEDDING)_PROVIDER$|^PLACE_DATA$/.test(
        name,
      )
    )
      env[name] = value;
  return {
    ...env,
    TRIP_DATA_DIR: folder,
    ENABLE_MOCK_MODE: "true",
    ENABLE_DEBUG_MODE: "true",
    ...extra,
  };
}
const stored = () => ({
  KV_REST_API_URL: redis.url,
  KV_REST_API_TOKEN: redis.token,
  VERCEL: "1",
});
/** LLM이 응답하지 않아 생성 요청이 끝나지 않는 인스턴스의 설정 */
const hanging = () => ({
  ...stored(),
  ENABLE_MOCK_MODE: "false",
  ENABLE_MOCK_SEARCH: "true",
  LLM_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "sk-ant-test-only-0123456789abcdefghij",
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`,
});

type Message = {
  ready?: boolean;
  id: number;
  status?: number;
  setCookie?: string | null;
  text?: string;
  failed?: string;
};
type Response_ = {
  status: number;
  setCookie: string | null;
  text: () => Promise<string>;
};

async function instance(t: TestContext, extra: Record<string, string>) {
  const child: ChildProcess = fork(
    path.join(__dirname, "redis-instance.ts"),
    [],
    {
      execArgv: ["--import", "tsx"],
      env: environment(extra),
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    },
  );
  let stderr = "";
  child.stderr!.on("data", (chunk) => (stderr += chunk));
  const waiting = new Map<string, (m: Message) => void>();
  const died = new Promise<never>((_, reject) =>
    child.on("exit", (code) =>
      reject(new Error(`인스턴스 종료(${code}): ${stderr}`)),
    ),
  );
  died.catch(() => {});
  const next = (key: string) =>
    Promise.race([
      new Promise<Message>((done) => waiting.set(key, done)),
      died,
    ]);
  const ready = next("ready");
  child.on("message", (m: Message) => {
    const key = m.ready
      ? "ready"
      : `${m.id}:${m.text === undefined && !m.failed ? "head" : "body"}`;
    if (m.failed) waiting.get(`${m.id}:head`)?.(m);
    waiting.get(key)?.(m);
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const gone = new Promise((done) => child.once("exit", done));
    child.kill("SIGKILL");
    await gone;
  };
  t.after(stop);
  await ready;
  let count = 0;
  async function call(
    method: Call["method"],
    route: string,
    cookie = "",
    body?: unknown,
  ): Promise<Response_> {
    const id = ++count;
    const head = next(`${id}:head`);
    const rest = next(`${id}:body`);
    rest.catch(() => {});
    child.send({ id, method, path: route, cookie, body } satisfies Call);
    const first = await head;
    assert.ok(!first.failed, first.failed);
    return {
      status: first.status!,
      setCookie: first.setCookie ?? null,
      text: async () => (await rest).text!,
    };
  }
  const json = async <T>(res: Response_) => JSON.parse(await res.text()) as T;
  async function session() {
    const res = await call("GET", "config");
    assert.equal(res.status, 200, await res.text());
    return res.setCookie!.split(";")[0];
  }
  /** 생성·수정 스트림의 마지막 줄 */
  async function result(route: string, cookie: string, body: unknown) {
    const res = await call("POST", route, cookie, body);
    const text = await res.text();
    assert.equal(res.status, 200, text);
    const last = JSON.parse(text.trim().split("\n").at(-1)!);
    assert.equal(last.type, "result", JSON.stringify(last));
    return last.trip as Trip;
  }
  const config = async (cookie: string) =>
    json<{
      storage: string;
      configured: boolean;
      busy: boolean;
      storageWarnings: string[];
      history: { threadId: string; runId: string }[];
    }>(await call("GET", "config", cookie));
  return { call, json, session, result, config, stop };
}
type Instance = Awaited<ReturnType<typeof instance>>;

const generate = (i: Instance, cookie: string) =>
  i.result("travel/generate", cookie, family());
const chat = (t: Trip, message = "둘째 날 실내") => ({
  threadId: t.threadId,
  action: "chat",
  message,
});
/** 끝나지 않는 생성 요청을 보내고 LLM까지 도달한 것을 확인한다. */
async function occupy(i: Instance, cookie: string) {
  const before = llmRequests;
  const res = await i.call("POST", "travel/generate", cookie, family());
  assert.equal(res.status, 200);
  for (let n = 0; llmRequests === before; n++) {
    assert.ok(n < 6000, "LLM 호출이 시작되지 않음");
    await new Promise((done) => setTimeout(done, 10));
  }
}
const noFiles = () => {
  assert.deepEqual(readdirSync(folder), [], "파일을 만들지 않는다");
  assert.equal(existsSync(localData), hadLocalData);
};

test("A에서 만든 일정을 B에서 열고 채팅으로 고치고 지운다", async (t) => {
  const [a, b] = await Promise.all([
    instance(t, stored()),
    instance(t, stored()),
  ]);
  const cookie = await a.session();
  const made = await generate(a, cookie);
  const config = await b.config(cookie);
  assert.equal(config.storage, "redis");
  assert.deepEqual(
    config.history.map((h) => h.threadId),
    [made.threadId],
  );
  const route = "travel/" + made.threadId;
  const opened = await b.call("GET", route, cookie);
  assert.equal(opened.status, 200);
  assert.deepEqual(await b.json(opened), made);
  const indoor = await b.result("chat", cookie, chat(made));
  assert.ok(indoor.itinerary[1].visits.every((v) => v.place.indoor));
  // A는 앞서 만든 내용을 메모리에서 답하지 않고 B의 수정을 보여 준다.
  assert.deepEqual(await a.json(await a.call("GET", route, cookie)), indoor);
  // 대화 조건(둘째 날 실내)도 다른 인스턴스로 이어진다.
  const locked = await a.result("travel/revise", cookie, {
    threadId: made.threadId,
    action: "lock",
    placeId: indoor.itinerary[0].visits[0].place.id,
    message: "",
  });
  assert.ok(locked.itinerary[1].visits.every((v) => v.place.indoor));
  assert.equal((await b.config(cookie)).history.length, 3);
  const old = await b.call("GET", "workflow/" + made.runId, cookie);
  assert.equal(old.status, 200);

  assert.equal((await b.call("DELETE", route, cookie)).status, 200);
  assert.equal((await a.call("GET", route, cookie)).status, 404);
  assert.deepEqual((await a.config(cookie)).history, []);
  assert.equal((await a.call("POST", "chat", cookie, chat(made))).status, 404);
  assert.equal((await a.call("DELETE", route, cookie)).status, 404);
  noFiles();
});

test("A가 발급한 쿠키로 B에서 바로 생성할 수 있다", async (t) => {
  const [a, b] = await Promise.all([
    instance(t, stored()),
    instance(t, stored()),
  ]);
  const cookie = await a.session();
  const made = await generate(b, cookie);
  assert.equal((await a.config(cookie)).history[0].threadId, made.threadId);
});

test("첫 일정을 만드는 세션의 쿠키를 다른 인스턴스가 받아도 결과를 찾는다", async (t) => {
  const [a, b] = await Promise.all([
    instance(t, stored()),
    instance(t, stored()),
  ]);
  const cookie = await a.session();
  // B는 저장된 일정이 하나도 없을 때 이 쿠키를 먼저 본다.
  assert.deepEqual((await b.config(cookie)).history, []);
  const running = await a.call("POST", "travel/generate", cookie, family());
  assert.equal(running.status, 200);
  const made = JSON.parse((await running.text()).trim().split("\n").at(-1)!)
    .trip as Trip;
  const config = await b.config(cookie);
  assert.equal(config.busy, false);
  assert.deepEqual(
    config.history.map((h) => h.threadId),
    [made.threadId],
  );
});

test("첫 일정을 만드는 중에도 다른 인스턴스가 진행 중임을 안다", async (t) => {
  const a = await instance(t, hanging());
  const b = await instance(t, stored());
  const cookie = await a.session();
  await occupy(a, cookie);
  const config = await b.config(cookie);
  assert.equal(config.busy, true);
  const res = await b.call("POST", "travel/generate", cookie, family());
  assert.equal(res.status, 409, await res.text());
});

test("UPSTASH_REDIS_REST_ 변수도 저장소로 쓴다", async (t) => {
  const env = {
    UPSTASH_REDIS_REST_URL: redis.url,
    UPSTASH_REDIS_REST_TOKEN: redis.token,
  };
  const [a, b] = await Promise.all([instance(t, env), instance(t, env)]);
  const cookie = await a.session();
  const made = await generate(a, cookie);
  assert.equal((await b.config(cookie)).storage, "redis");
  assert.equal(
    (await b.call("GET", "travel/" + made.threadId, cookie)).status,
    200,
  );
  noFiles();
});

test("다른 쿠키로는 열고 고치고 지울 수 없다", async (t) => {
  const [a, b] = await Promise.all([
    instance(t, stored()),
    instance(t, stored()),
  ]);
  const mine = await a.session();
  const made = await generate(a, mine);
  const other = await b.session();
  await generate(b, other);
  for (const cookie of [
    other,
    "tripmate=" + crypto.randomUUID(),
    "tripmate=*",
  ]) {
    for (const [method, route, body, status] of [
      ["GET", "travel/" + made.threadId, undefined, 404],
      ["GET", "workflow/" + made.runId, undefined, 404],
      ["POST", "chat", chat(made), cookie === other ? 404 : 401],
      [
        "DELETE",
        "travel/" + made.threadId,
        undefined,
        cookie === other ? 404 : 401,
      ],
    ] as const) {
      const res = await b.call(method, route, cookie, body);
      // 모르는 세션은 401(새로고침)과 404 어느 쪽이어도 내용을 주지 않으면 된다.
      assert.ok(
        cookie === other
          ? res.status === status
          : [401, 404].includes(res.status),
        `${cookie === other ? "남의" : "지어낸"} 쿠키 ${method} ${route}: ${res.status}`,
      );
    }
  }
  assert.equal(
    (await b.call("GET", "travel/" + made.threadId, mine)).status,
    200,
  );
  const id = mine.split("=")[1];
  assert.ok(
    !JSON.stringify(redis.log).includes(id),
    "쿠키 값을 저장소의 키나 값에 그대로 쓰지 않는다",
  );
});

test("같은 세션의 동시 실행은 다른 인스턴스에서도 409", async (t) => {
  const a = await instance(t, hanging());
  const b = await instance(t, stored());
  const cookie = await b.session();
  const made = await generate(b, cookie);
  await occupy(a, cookie);
  assert.equal((await b.config(cookie)).busy, true);
  const res = await b.call("POST", "chat", cookie, chat(made));
  assert.equal(res.status, 409, await res.text());
  assert.equal(
    (await b.call("DELETE", "travel/" + made.threadId, cookie)).status,
    409,
  );
});

test("거의 동시에 온 같은 세션의 요청은 하나만 실행한다", async (t) => {
  const [a, b] = await Promise.all([
    instance(t, hanging()),
    instance(t, hanging()),
  ]);
  const cookie = await a.session();
  const both = await Promise.all(
    [a, b].map((i) => i.call("POST", "travel/generate", cookie, family())),
  );
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
});

test("서버 전체의 네 번째 실행은 429이고, 거절된 세션은 잠기지 않는다", async (t) => {
  const [a, b] = await Promise.all([
    instance(t, hanging()),
    instance(t, hanging()),
  ]);
  const cookies = [];
  for (let n = 0; n < 4; n++) cookies.push(await a.session());
  await occupy(a, cookies[0]);
  await occupy(a, cookies[1]);
  await occupy(b, cookies[2]);
  const res = await b.call("POST", "travel/generate", cookies[3], family());
  assert.equal(res.status, 429, await res.text());
  assert.equal((await a.config(cookies[3])).busy, false);
});

test("실행 중에 인스턴스가 죽어도 잠금이 만료되면 다시 실행한다", async (t) => {
  const a = await instance(t, hanging());
  const b = await instance(t, stored());
  const cookies = [];
  for (let n = 0; n < 3; n++) cookies.push(await b.session());
  for (const cookie of cookies) await occupy(a, cookie);
  const other = await b.session();
  await a.stop();
  const blocked = await b.call("POST", "travel/generate", cookies[0], family());
  assert.equal(blocked.status, 409, "만료 전에는 잠겨 있다");
  assert.equal(
    (await b.call("POST", "travel/generate", other, family())).status,
    429,
  );
  // 함수 제한 300초와 실행 제한 5분을 충분히 넘긴다.
  redis.advance(15 * 60_000);
  assert.equal((await b.config(cookies[0])).busy, false);
  await generate(b, cookies[0]);
  await generate(b, other);
});

test("실행이 끝나면 잠금을 바로 푼다", async (t) => {
  const a = await instance(t, stored());
  const b = await instance(t, stored());
  const cookie = await a.session();
  for (let n = 0; n < 3; n++) {
    await generate(a, cookie);
    await generate(b, cookie);
  }
  assert.equal((await b.config(cookie)).busy, false);
});

test("저장에 실패하면 결과를 보여 주고 알린다", async (t) => {
  const a = await instance(t, stored());
  const cookie = await a.session();
  // 잠금처럼 작은 명령은 두고 일정처럼 큰 값을 쓰는 명령만 실패시킨다.
  redis.failWhen((command) => command.some((part) => part.length > 2000));
  const made = await generate(a, cookie);
  assert.ok(made.itinerary.length);
  assert.match(made.finalResponse, /저장하지 못했습니다/);
  assert.ok(!made.finalResponse.includes(redis.url));
  assert.ok(!made.finalResponse.includes(redis.token));
  redis.failWhen();
  assert.equal((await a.config(cookie)).busy, false, "잠금은 푼다");
  noFiles();
});

const bigValue = (command: string[]) =>
  command.some((part) => part.length > 2000);
const lock = (t: Trip) => ({
  threadId: t.threadId,
  action: "lock",
  placeId: t.itinerary[0].visits[0].place.id,
  message: "",
});

test("저장소가 돌아오면 다시 저장해 다른 인스턴스에서도 보인다", async (t) => {
  const a = await instance(t, stored());
  const b = await instance(t, stored());
  const cookie = await a.session();
  redis.failWhen(bigValue);
  const made = await generate(a, cookie);
  redis.failWhen();
  assert.deepEqual((await a.config(cookie)).storageWarnings, []);
  const res = await b.call("GET", "travel/" + made.threadId, cookie);
  assert.equal(res.status, 200);
  assert.doesNotMatch((await b.json<Trip>(res)).finalResponse, /저장하지 못/);
});

test("저장하지 못한 옛 결과가 다른 인스턴스의 새 수정을 덮어쓰지 않는다", async (t) => {
  const a = await instance(t, stored());
  const b = await instance(t, stored());
  const cookie = await a.session();
  const made = await generate(a, cookie);
  redis.failWhen(bigValue);
  await a.result("chat", cookie, chat(made));
  redis.failWhen();
  const newer = await b.result("travel/revise", cookie, lock(made));
  await a.config(cookie);
  for (const i of [a, b]) {
    const res = await i.call("GET", "travel/" + made.threadId, cookie);
    assert.equal((await i.json<Trip>(res)).runId, newer.runId);
  }
});

test("저장소 장애는 내부 정보 없이 오류로 알리고 쿠키를 덮어쓰지 않는다", async (t) => {
  const a = await instance(t, stored());
  const b = await instance(t, stored());
  const cookie = await a.session();
  const made = await generate(a, cookie);
  redis.setDown(true);
  for (const res of [
    await b.call("GET", "config", cookie),
    await b.call("GET", "travel/" + made.threadId, cookie),
    await b.call("POST", "chat", cookie, chat(made)),
  ]) {
    const text = await res.text();
    assert.ok(res.status >= 500, `${res.status} ${text}`);
    assert.match(JSON.parse(text).error, /[가-힣]/);
    assert.ok(!text.includes(redis.url) && !text.includes(redis.token), text);
    assert.equal(res.setCookie, null);
  }
  redis.setDown(false);
  assert.equal((await b.config(cookie)).history.length, 1);
  noFiles();
});

test("VERCEL인데 저장소가 없으면 생성은 503이고 파일을 만들지 않는다", async (t) => {
  const a = await instance(t, { VERCEL: "1" });
  const res = await a.call("GET", "config");
  assert.equal(res.status, 200);
  const config = await a.json<{ storage: string; configured: boolean }>(res);
  assert.equal(config.storage, "missing");
  assert.equal(config.configured, false);
  const cookie = res.setCookie?.split(";")[0] ?? "";
  const made = await a.call("POST", "travel/generate", cookie, family());
  assert.equal(made.status, 503, await made.text());
  noFiles();
});

test("저장소 변수가 없고 VERCEL도 아니면 파일에 저장한다", async (t) => {
  const own = mkdtempSync(path.join(tmpdir(), "tripmate-redis-file-"));
  t.after(() => rmSync(own, { recursive: true, force: true }));
  const a = await instance(t, { TRIP_DATA_DIR: own });
  const cookie = await a.session();
  await generate(a, cookie);
  assert.equal((await a.config(cookie)).storage, "file");
  assert.ok(readdirSync(own).length);
  assert.equal(redis.log.length, 0);
});

test("수정이 쌓여도 요청 한 건은 저장소 한도 안이다", async (t) => {
  const a = await instance(t, stored());
  const cookie = await a.session();
  const made = await generate(a, cookie);
  const placeId = made.itinerary[0].visits[0].place.id;
  for (let n = 0; n < 8; n++)
    await a.result("travel/revise", cookie, {
      threadId: made.threadId,
      action: n % 2 ? "unlock" : "lock",
      placeId,
      message: "",
    });
  t.diagnostic(`가장 큰 저장소 요청: ${redis.largestRequest}바이트`);
  assert.ok(redis.largestRequest < 10 * 1024 * 1024);
  assert.equal((await a.config(cookie)).history.length, 9);
});
