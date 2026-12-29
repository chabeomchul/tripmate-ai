// 실행 제한, 만료, 최종 오류 문구 테스트. 실제 SDK를 로컬 대역 서버에 연결하며 외부 호출은 없다.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { runTrip } from "../src/lib/graph";
import { generate, get, ndjson, post, session } from "./api";
import { family } from "./helpers";

const key = "sk-ant-test-only-0123456789abcdefghij";
/** hang: 응답하지 않음, 숫자: 그 상태 코드로 실패, 문자열: 그 stop_reason으로 응답 */
let mode: "hang" | number | string;
let server: Server;
let requests = 0;
let closed = 0;
const saved = { ...process.env };

before(async () => {
  server = createServer((req, res) => {
    requests++;
    res.on("close", () => {
      if (!res.writableEnded) closed++;
    });
    req.resume();
    if (mode === "hang") return;
    res.setHeader("Content-Type", "application/json");
    if (typeof mode === "number") {
      res.statusCode = mode;
      const message = `invalid key ${key} at C:\\internal\\path`;
      res.end(JSON.stringify({ type: "error", error: { message } }));
      return;
    }
    res.end(
      JSON.stringify({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "test",
        content: [{ type: "text", text: "{}" }],
        stop_reason: mode,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
after(() => {
  process.env = saved;
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  for (const name of Object.keys(process.env))
    if (/^(OPENAI|ANTHROPIC)_|^LLM_PROVIDER$|^ENABLE_/.test(name))
      delete process.env[name];
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    LLM_PROVIDER: "anthropic",
    ANTHROPIC_BASE_URL: url,
    OPENAI_BASE_URL: url + "/v1",
    ANTHROPIC_API_KEY: key,
    OPENAI_API_KEY: key,
    ENABLE_MOCK_SEARCH: "true",
  });
  mode = "hang";
  requests = 0;
  closed = 0;
});
async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await new Promise((done) => setImmediate(done));
    await new Promise((done) => server.getConnections(done));
  }
  assert.fail("기다려도 일어나지 않음: " + what);
}
const isBusy = async (cookie: string) =>
  (await (await get("config", cookie)).json()).busy as boolean;
/** Vercel의 300초보다 먼저 끝나는 앱의 실행 제한 */
const limit = 270_000;
const input = () => ({ preferences: family({ notes: "실내 위주" }) });

for (const provider of ["anthropic", "openai"])
  for (const [name, state] of [
    ["응답 대기", "hang"],
    ["재시도 대기", 500],
  ] as const)
    test(`${provider}: ${name} 중 중단하면 호출이 멈추고 이유를 던진다`, async () => {
      process.env.LLM_PROVIDER = provider;
      mode = state;
      const stop = new AbortController();
      const reason = new Error("중단 이유");
      const running = runTrip({
        input: input(),
        sessionId: "abort-" + provider + name,
        threadId: crypto.randomUUID(),
        runId: crypto.randomUUID(),
        emit: () => {},
        signal: stop.signal,
      });
      const result = assert.rejects(running, reason);
      while (!requests) await new Promise((done) => setTimeout(done, 5));
      stop.abort(reason);
      await result;
      if (state === "hang") await until(() => closed === 1, "연결 종료");
      const sent = requests;
      // 첫 재시도 간격(1~2초)이 지나도 새 요청이 없어야 한다.
      await new Promise((done) => setTimeout(done, 2500));
      assert.equal(requests, sent);
    });

test("4분 30초가 지나면 이유를 알리고 끝나며 세션이 풀린다", async (t) => {
  const cookie = await session();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const body = ndjson(await post("travel/generate", input().preferences, cookie));
  await until(() => requests === 1, "첫 LLM 호출");
  t.mock.timers.tick(limit - 5000);
  assert.equal(await isBusy(cookie), true, "제한 전에는 계속 실행");
  t.mock.timers.tick(5000);
  const [node, last] = (await body).slice(-2);
  assert.equal(last.type, "error");
  assert.match((last as { error: string }).error, /4분 30초/);
  assert.ok(node.type === "log" && node.log.status === "error");
  assert.match(node.log.message!, /4분 30초/, "멈춘 단계도 화면에 알린다");
  assert.equal(await isBusy(cookie), false);
});

test("연결이 끊긴 실행도 4분 30초 뒤 세션이 풀린다", async (t) => {
  const cookie = await session();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const res = await post("travel/generate", input().preferences, cookie);
  await until(() => requests === 1, "첫 LLM 호출");
  await res.body!.cancel();
  assert.equal(await isBusy(cookie), true, "끊겨도 실행은 계속");
  t.mock.timers.tick(limit);
  await until(async () => !(await isBusy(cookie)), "세션 해제");
});

test("서버 전체에서 동시에 3개까지만 실행한다", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cookies = await Promise.all([1, 2, 3, 4].map(() => session()));
  const start = (cookie: string) =>
    post("travel/generate", input().preferences, cookie);
  const running = await Promise.all(cookies.slice(0, 3).map(start));
  assert.deepEqual(running.map((r) => r.status), [200, 200, 200]);
  const rejected = await start(cookies[3]);
  assert.equal(rejected.status, 429);
  assert.match((await rejected.json()).error, /[가-힣]/);
  assert.equal(await isBusy(cookies[3]), false);
  assert.equal((await start(cookies[0])).status, 409, "같은 세션은 409");
  await until(() => requests === 3, "LLM 호출 3개");
  t.mock.timers.tick(limit);
  await Promise.all(running.map((r) => r.text()));
  process.env.ENABLE_MOCK_MODE = "true";
  t.mock.timers.reset();
  assert.ok((await generate(cookies[3], family())).trip.isValid);
});

for (const [state, message] of [
  [401, /인증/],
  [404, /모델/],
  [429, /한도/],
  [400, /오류\(400\)/],
  ["max_tokens", /잘렸/],
  ["refusal", /거절/],
  ["end_turn", /형식/],
] as [number | string, RegExp][])
  test(`마지막 오류가 원인을 알리고 내부 정보는 숨긴다: ${state}`, async () => {
    mode = state;
    for (const debug of ["true", "false"]) {
      process.env.ENABLE_DEBUG_MODE = debug;
      const cookie = await session();
      const lines = await ndjson(
        await post("travel/generate", input().preferences, cookie),
      );
      const last = lines.at(-1)!;
      assert.equal(last.type, "error");
      assert.match((last as { error: string }).error, message);
      assert.doesNotMatch(JSON.stringify(lines), /sk-ant|internal|127\.0\.0\.1/);
      assert.equal(await isBusy(cookie), false);
    }
  });

test("인덱싱 오류도 원인을 알리고 내부 정보는 숨긴다", async () => {
  Object.assign(process.env, {
    ENABLE_MOCK_SEARCH: "false",
    ENABLE_DEBUG_MODE: "true",
    OPENAI_EMBEDDING_MODEL: "test-limits",
  });
  mode = 401;
  const res = await post("knowledge/index", {}, await session());
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.match(text, /인증/);
  assert.doesNotMatch(text, /sk-ant|internal/);
});

test("실행 없이 세션만 이어 써도 24시간 뒤 변경할 수 있다", async (t) => {
  process.env.ENABLE_MOCK_MODE = "true";
  const hour = 3_600_000;
  const cookie = await session();
  const { trip } = await generate(cookie, family());
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(20 * hour);
  assert.equal((await get("travel/" + trip.threadId, cookie)).status, 200);
  t.mock.timers.tick(20 * hour);
  const change = { threadId: trip.threadId, action: "chat", message: "하루 4곳까지만" };
  const lines = await ndjson(await post("chat", change, cookie));
  assert.equal(lines.at(-1)!.type, "result", JSON.stringify(lines.at(-1)));
  // 오래 쉬어 메모리에서 내려가도 저장된 일정은 이어진다.
  t.mock.timers.tick(25 * hour);
  const later = await ndjson(await post("chat", change, cookie));
  assert.equal(later.at(-1)!.type, "result", JSON.stringify(later.at(-1)));
});

test("저장된 상태가 없는 여행은 바꾸지 않고 다시 생성하도록 안내한다", async () => {
  process.env.ENABLE_MOCK_MODE = "true";
  const threadId = crypto.randomUUID();
  await assert.rejects(
    runTrip({
      input: { threadId, action: "chat", message: "하루 4곳까지만" },
      sessionId: "none",
      threadId,
      runId: crypto.randomUUID(),
      emit: () => {},
    }),
    /다시 생성하세요/,
  );
});

test("설정값이 틀리면 호출하지 않고 변수 이름만 안내한다", async () => {
  for (const [name, value] of [
    ["LLM_PROVIDER", "secret-claude"],
    ["ENABLE_MOCK_MODE", "secret-yes"],
    ["ENABLE_MOCK_SEARCH", "secret-1"],
  ]) {
    const old = process.env[name];
    process.env[name] = value;
    const cookie = await session();
    const res = await post("travel/generate", family(), cookie);
    assert.equal(res.status, 503, name);
    const text = await res.text();
    assert.ok(text.includes(name), text);
    assert.ok(!text.includes("API_KEY"), "키 문제로 안내하지 않음");
    const config = await (await get("config", cookie)).text();
    assert.ok(!(text + config).includes(value));
    await assert.rejects(
      runTrip({
        input: input(),
        sessionId: name,
        threadId: crypto.randomUUID(),
        runId: crypto.randomUUID(),
        emit: () => {},
      }),
    );
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  }
  assert.equal(requests, 0);
});
