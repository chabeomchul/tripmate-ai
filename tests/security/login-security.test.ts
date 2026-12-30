// 로그인 우회 시도. 구현을 보지 않고 공통 약속만으로 쓴 시험이며, 실제 next 서버에 HTTP로 요청한다.
// 계정과 비밀값은 실행할 때마다 새로 만든다. 저장소는 임시 폴더나 가짜 Redis만 쓴다.
// 처음에 `next build`를 한 번 한다. 이미 빌드했으면 LOGIN_TEST_SKIP_BUILD=1로 건너뛴다.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser } from "@playwright/test";
import { fakeRedis, type FakeRedis } from "../fake-redis";
import { family } from "../helpers";

const nextBin = path.join("node_modules", "next", "dist", "bin", "next");
const root = mkdtempSync(path.join(tmpdir(), "tripmate-login-"));
const running = new Set<Server>();
const outputs: (() => string)[] = [];
/** 서버 로그와 응답에 나오면 안 되는 값 */
const secrets: string[] = [];

/* ---------- 계정 ---------- */
type Account = { id: string; password: string; entry: string };
function account(id: string): Account {
  const password = "pw-" + randomBytes(12).toString("base64url") + "-한글";
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  const entry = `${id}:${salt.toString("base64url")}:${hash.toString("base64url")}`;
  secrets.push(password, hash.toString("base64url"));
  return { id, password, entry };
}
const newSecret = () => {
  const secret = randomBytes(32).toString("base64url");
  secrets.push(secret);
  return secret;
};
const a = account("user-a");
const b = account("user_b");
const c = account("userc");
const secret = newSecret();
const users = (...list: Account[]) => list.map((u) => u.entry).join(",");
const loginOn = (extra: Record<string, string> = {}) => ({
  LOGIN_USERS: users(a, b, c),
  LOGIN_SECRET: secret,
  ...extra,
});

/* ---------- 서버 ---------- */
/** 서버의 시계를 파일에 적은 밀리초만큼 옮긴다. 만료와 10분 창을 기다리지 않고 시험한다. */
const clockScript = path.join(root, "clock.cjs");
writeFileSync(
  clockScript,
  `const { readFileSync } = require("node:fs");
const file = process.env.TEST_CLOCK_FILE;
if (file) {
  const Real = Date;
  let offset = 0;
  const read = () => { try { offset = Number(readFileSync(file, "utf8")) || 0; } catch {} };
  read();
  setInterval(read, 50).unref();
  // class로 바꾸면 new 없는 Date()와 instanceof가 깨지므로 원래 Date를 감싼다.
  const now = () => Real.now() + offset;
  globalThis.Date = new Proxy(Real, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length ? args : [now()], newTarget),
    apply: () => new Real(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
  });
}
`,
);

/** 부모의 키, 저장소, 로그인 설정은 물려주지 않는다. 빈 값은 .env 파일이 채우지 못하게 막는다. */
function environment(extra: Record<string, string>) {
  const env = {} as NodeJS.ProcessEnv;
  for (const [name, value] of Object.entries(process.env))
    if (!/^(KV_|UPSTASH_|VERCEL|LOGIN_|OPENAI_|ANTHROPIC_|TOUR_)/.test(name))
      env[name] = value;
  return Object.assign(env, {
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    ENABLE_MOCK_MODE: "true",
    ENABLE_DEBUG_MODE: "true",
    PLACE_DATA: "sample",
    KV_REST_API_URL: "",
    KV_REST_API_TOKEN: "",
    UPSTASH_REDIS_REST_URL: "",
    UPSTASH_REDIS_REST_TOKEN: "",
    OPENAI_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    TOUR_API_KEY: "",
    ...extra,
  });
}
const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });

type Options = {
  headers?: Record<string, string>;
  body?: unknown;
  cookie?: string;
};
type Reply = {
  status: number;
  headers: IncomingHttpHeaders;
  cookies: string[];
  text: string;
  json: () => Record<string, unknown> & { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

async function start(extra: Record<string, string> = {}, data?: string) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const folder = data ?? mkdtempSync(path.join(root, "data-"));
  const clock = path.join(mkdtempSync(path.join(root, "clock-")), "offset");
  writeFileSync(clock, "0");
  const child: ChildProcess = spawn(
    process.execPath,
    [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"],
    {
      env: environment({
        TRIP_DATA_DIR: folder,
        TEST_CLOCK_FILE: clock,
        NODE_OPTIONS: `--require="${clockScript.replaceAll("\\", "/")}"`,
        ...extra,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  outputs.push(() => output);

  /** 경로를 고치지 않고 그대로 보낸다. fetch는 `..`과 인코딩을 먼저 정리해 우회를 시험할 수 없다. */
  function send(method: string, target: string, options: Options = {}) {
    const body =
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body);
    const headers: Record<string, string> = {
      ...(body === undefined
        ? {}
        : {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          }),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...options.headers,
    };
    return new Promise<Reply>((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port, method, path: target, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            resolve({
              status: res.statusCode!,
              headers: res.headers,
              cookies: res.headers["set-cookie"] ?? [],
              text,
              json: () => JSON.parse(text),
            });
          });
        },
      );
      req.setTimeout(60_000, () =>
        req.destroy(new Error("응답 없음 " + target)),
      );
      req.on("error", reject);
      req.end(body);
    });
  }
  const server = {
    origin,
    data: folder,
    send,
    output: () => output,
    /** 서버 시계를 앞(+)이나 뒤(-)로 옮긴다. */
    async clock(ms: number) {
      writeFileSync(clock, String(ms));
      await new Promise((done) => setTimeout(done, 300));
    },
    async stop() {
      running.delete(server);
      if (child.exitCode !== null || child.signalCode) return;
      const gone = new Promise((done) => child.once("exit", done));
      child.kill("SIGKILL");
      await gone;
    },
  };
  running.add(server);
  for (let i = 0; ; i++) {
    assert.ok(child.exitCode === null, "서버가 종료됨:\n" + output);
    try {
      await send("GET", "/icon.svg");
      return server;
    } catch (e) {
      if (i > 600) throw e;
      await new Promise((done) => setTimeout(done, 100));
    }
  }
}
type Server = {
  origin: string;
  data: string;
  send: (method: string, target: string, options?: Options) => Promise<Reply>;
  output: () => string;
  clock: (ms: number) => Promise<void>;
  stop: () => Promise<void>;
};

/* ---------- 도우미 ---------- */
const login = (
  s: Server,
  id: unknown,
  password: unknown,
  headers: Record<string, string> = {},
) => s.send("POST", "/api/login", { body: { id, password }, headers });
/** 응답의 쿠키를 다음 요청에 보낼 문자열로 바꾼다. */
const jar = (res: Reply) => res.cookies.map((v) => v.split(";")[0]).join("; ");
async function signIn(s: Server, u: Account) {
  const res = await login(s, u.id, u.password);
  assert.equal(res.status, 200, `로그인 실패: ${res.status} ${res.text}`);
  assert.deepEqual(res.json(), { ok: true, user: u.id });
  assert.ok(res.cookies.length, "로그인 쿠키가 없음");
  return jar(res);
}
function ndjsonTrip(res: Reply) {
  assert.equal(res.status, 200, res.text);
  const last = JSON.parse(res.text.trim().split("\n").at(-1)!);
  assert.equal(last.type, "result", JSON.stringify(last));
  return last.trip as { threadId: string; runId: string };
}
const generate = async (s: Server, cookie: string) =>
  ndjsonTrip(
    await s.send("POST", "/api/travel/generate", { cookie, body: family() }),
  );
async function history(s: Server, cookie: string) {
  const res = await s.send("GET", "/api/config", { cookie });
  assert.equal(res.status, 200, res.text);
  return (res.json().history as { threadId: string }[]).map((h) => h.threadId);
}
const isLoginPage = (html: string) => /type="password"/.test(html);
/** 같은 사이트 안의 이동을 따라간다. 밖으로 보내면 실패다. */
async function follow(
  s: Server,
  method: string,
  target: string,
  options: Options = {},
) {
  let at = target;
  for (let hop = 0; ; hop++) {
    const res = await s.send(method, at, options);
    const location = res.headers.location;
    if (res.status < 300 || res.status >= 400 || !location || hop === 5)
      return { ...res, path: at };
    const next = new URL(location, s.origin + "/");
    assert.ok(
      ["127.0.0.1", "localhost"].includes(next.hostname),
      `${target}이 밖으로 이동: ${location}`,
    );
    at = next.pathname + next.search;
  }
}
/** 로그인 없는 요청은 어떤 모양이든 로그인 화면 말고는 성공 응답을 받지 못한다. */
async function assertClosed(
  s: Server,
  method: string,
  target: string,
  options: Options = {},
) {
  const res = await follow(s, method, target, options);
  const label = `${method} ${target} → ${res.status} ${res.path}`;
  if (res.status >= 200 && res.status < 300)
    assert.ok(
      new URL(res.path, s.origin).pathname === "/login" ||
        isLoginPage(res.text),
      label + "\n" + res.text.slice(0, 200),
    );
  assert.ok(res.status < 500, label);
  assert.doesNotMatch(
    res.text,
    /"history"|"latitude"|"executionLogs"|"configured"/,
    label,
  );
}
async function assertUnauthorized(res: Reply, label: string) {
  assert.equal(
    res.status,
    401,
    `${label}: ${res.status} ${res.text.slice(0, 200)}`,
  );
}
/** 쿠키가 통하지 않는지 API와 화면 양쪽에서 확인한다. */
async function assertRejected(s: Server, cookie: string, label: string) {
  await assertUnauthorized(
    await s.send("GET", "/api/config", { cookie }),
    label,
  );
  const page = await s.send("GET", "/", { cookie });
  assert.ok(
    page.status >= 300 && page.status < 400,
    `${label}: 화면 ${page.status}`,
  );
  assert.equal(
    new URL(page.headers.location!, s.origin).pathname,
    "/login",
    label,
  );
}
const someId = "00000000-0000-4000-8000-000000000000";
const apiPaths = [
  "/api/config",
  "/api/travel/generate",
  "/api/travel/revise",
  "/api/chat",
  "/api/travel/" + someId,
  "/api/workflow/" + someId,
  "/api/knowledge",
  "/api/knowledge/index",
  "/api/search",
  "/api/anything",
];

/* ---------- 준비 ---------- */
before(async () => {
  if (process.env.LOGIN_TEST_SKIP_BUILD) return;
  const child = spawn(process.execPath, [nextBin, "build", "--webpack"], {
    env: environment({ TRIP_DATA_DIR: path.join(root, "build") }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const code = await new Promise((done) => child.once("exit", done));
  assert.equal(code, 0, output);
});
after(async () => {
  await Promise.all([...running].map((s) => s.stop()));
  rmSync(root, { recursive: true, force: true });
});

/* ---------- 로그인 켜짐: 로그인 없는 요청 ---------- */
describe("로그인 없이 접근", () => {
  let s: Server;
  before(async () => {
    s = await start(loginOn());
  });
  after(() => s.stop());

  test("화면은 /login으로 보내고 원래 주소를 next로 넘긴다", async () => {
    for (const target of ["/", "/developer", "/developer?tab=rag", "/nothing"])
      for (const method of ["GET", "HEAD"]) {
        const res = await s.send(method, target);
        const label = `${method} ${target} → ${res.status}`;
        assert.ok(res.status >= 300 && res.status < 400, label);
        const to = new URL(res.headers.location!, s.origin);
        assert.equal(to.pathname, "/login", label);
        const next = to.searchParams.get("next");
        if (target !== "/") assert.equal(next, target, label);
        else assert.ok(next === null || next === "/", label);
      }
  });

  test("화면 경로의 다른 메서드도 내용을 주지 않는다", async () => {
    for (const target of ["/", "/developer"])
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
        const res = await s.send(method, target);
        assert.ok(
          res.status >= 300 && res.status < 500,
          `${method} ${target} → ${res.status}`,
        );
      }
  });

  test("모든 API와 메서드는 401과 loginRequired", async () => {
    const open: string[] = [];
    for (const target of apiPaths)
      for (const method of [
        "GET",
        "HEAD",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS",
      ]) {
        const res = await s.send(method, target);
        if (res.status !== 401)
          open.push(`${method} ${target} → ${res.status}`);
        else if (method !== "HEAD") {
          const body = res.json();
          assert.equal(body.loginRequired, true, `${method} ${target}`);
          assert.match(String(body.error), /[가-힣]/, `${method} ${target}`);
        }
        assert.equal(
          res.cookies.length,
          0,
          `${method} ${target}이 쿠키를 발급`,
        );
      }
    assert.deepEqual(open, []);
  });

  const variants = [
    "/API/config",
    "/Api/Config",
    "/api/CONFIG",
    "/DEVELOPER",
    "/Developer",
    "/api/config/",
    "/developer/",
    "//api/config",
    "///api/config",
    "/api//config",
    "//developer",
    "/%61pi/config",
    "/api/%63onfig",
    "/%64eveloper",
    "/api%2Fconfig",
    "/api/config%2F",
    "/api/config%00",
    "/api/config%20",
    "/api/config;x",
    "/api/config.json",
    "/api/config.rsc",
    "/api/./config",
    "/api/x/../config",
    "/login/../api/config",
    "/login/%2e%2e/api/config",
    "/login%2F..%2Fapi%2Fconfig",
    "/login/..%2fapi/config",
    "/api/login/../config",
    "/api/login/%2e%2e/config",
    "/api/login%2F..%2Fconfig",
    "/api/loginx",
    "/api/login/config",
    "/loginx",
    "/login/developer",
    "/_next/static/../../api/config",
    "/_next/static/..%2F..%2Fapi/config",
    "/_next/static/%2e%2e/%2e%2e/developer",
    "/_next/image?url=%2Fapi%2Fconfig&w=64&q=75",
    "/favicon.ico/../api/config",
    "/icon.svg/../developer",
    "/api\\config",
    "/\\api/config",
    "/api/config?next=/login",
    "/api/config#/login",
    "/developer?_rsc=1",
  ];
  test("대소문자, 끝 슬래시, 이중 슬래시, 인코딩, 점 경로", async () => {
    const failed: string[] = [];
    for (const target of variants)
      for (const method of ["GET", "POST"])
        await assertClosed(s, method, target).catch((e) =>
          failed.push((e as Error).message.split("\n")[0]),
        );
    assert.deepEqual(failed, []);
  });

  // Next는 주소 안의 //를 고치라며 같은 주소로 308을 답한다. 로그인과 무관하고 내용은 없다.
  test("절대 주소 형식의 요청 줄", async () => {
    for (const target of [
      s.origin + "/api/config",
      "http://localhost/developer",
      "http://evil.example/api/config",
    ]) {
      const res = await s.send("GET", target);
      assert.equal(res.status, 308, target);
      assert.doesNotMatch(res.text, /"history"|"executionLogs"/, target);
    }
  });

  test("proxy가 건너뛰는 이미지 최적화 주소로 API를 읽을 수 없다", async () => {
    for (const url of ["/api/config", "/api/knowledge", "/developer"]) {
      const target = `/_next/image?url=${encodeURIComponent(url)}&w=640&q=75`;
      const res = await s.send("GET", target);
      assert.ok(res.status >= 400, `${url} → ${res.status}`);
      assert.doesNotMatch(res.text, /"history"|"latitude"|"configured"/, url);
    }
  });

  test("Next 내부 데이터, RSC, 세그먼트 요청", async () => {
    const build = readFileSync(path.join(".next", "BUILD_ID"), "utf8").trim();
    const failed: string[] = [];
    const attempts: [string, Record<string, string>][] = [
      [`/_next/data/${build}/developer.json`, { "x-nextjs-data": "1" }],
      [`/_next/data/${build}/index.json`, { "x-nextjs-data": "1" }],
      [`/_next/data/${build}/api/config.json`, {}],
      ["/developer", { rsc: "1" }],
      ["/", { rsc: "1" }],
      ["/developer", { rsc: "1", "next-router-prefetch": "1" }],
      [
        "/developer",
        {
          rsc: "1",
          "next-router-prefetch": "1",
          "next-router-segment-prefetch": "/_tree",
        },
      ],
      ["/developer.rsc", {}],
      ["/index.rsc", {}],
      ["/developer.segments/_tree.segment.rsc", {}],
      ["/developer.prefetch.rsc", {}],
      ["/api/config", { rsc: "1" }],
      ["/api/config", { "x-nextjs-data": "1" }],
    ];
    for (const [target, headers] of attempts)
      await assertClosed(s, "GET", target, { headers }).catch((e) =>
        failed.push(
          `${JSON.stringify(headers)} ${(e as Error).message.split("\n")[0]}`,
        ),
      );
    assert.deepEqual(failed, []);
  });

  test("내부 헤더를 위조해도 막는다", async () => {
    const subrequest = [
      "proxy",
      "middleware",
      "src/proxy",
      "src/middleware",
      "pages/_middleware",
      "proxy:proxy:proxy:proxy:proxy",
      "middleware:middleware:middleware:middleware:middleware",
      "src/middleware:src/middleware:src/middleware:src/middleware:src/middleware",
    ].map((v) => ({ "x-middleware-subrequest": v }));
    const forged: Record<string, string>[] = [
      ...subrequest,
      { "x-middleware-prefetch": "1", purpose: "prefetch" },
      { "x-middleware-skip": "1" },
      { "x-middleware-next": "1" },
      { "x-middleware-rewrite": "/login" },
      { "x-middleware-override-headers": "cookie" },
      { "x-matched-path": "/login" },
      { "x-invoke-path": "/login" },
      { "x-invoke-status": "200" },
      { "x-invoke-output": "/login" },
      { "x-now-route-matches": "1=login" },
      { "x-original-url": "/login" },
      { "x-rewrite-url": "/login" },
      { "x-forwarded-host": "evil.example" },
      { "x-forwarded-for": "127.0.0.1" },
      { "x-vercel-internal": "1", "x-vercel-id": "x" },
      { "next-action": "0".repeat(40) },
      { authorization: "Bearer admin" },
      { "x-user": a.id, "x-login-user": a.id, "x-tripmate-user": a.id },
    ];
    const failed: string[] = [];
    for (const headers of forged)
      for (const [method, target] of [
        ["GET", "/api/config"],
        ["POST", "/api/travel/generate"],
        ["GET", "/developer"],
      ]) {
        const res = await s.send(method, target, { headers });
        const ok = target.startsWith("/api/")
          ? res.status === 401
          : res.status >= 300 && res.status < 500;
        if (!ok)
          failed.push(
            `${JSON.stringify(headers)} ${method} ${target} → ${res.status}`,
          );
      }
    assert.deepEqual(failed, []);
  });

  test("로그인 화면과 정적 파일은 열려 있다", async () => {
    const page = await s.send("GET", "/login");
    assert.equal(page.status, 200);
    assert.ok(isLoginPage(page.text), "비밀번호 입력칸이 있어야 한다");
    const assets = [
      ...new Set(page.text.match(/\/_next\/static\/[^"'\s\\)]+\.(js|css)/g)),
    ];
    assert.ok(assets.length, "정적 파일이 없음");
    for (const asset of [...assets, "/icon.svg"])
      assert.equal((await s.send("GET", asset)).status, 200, asset);
  });
});

/* ---------- 로그인과 쿠키 ---------- */
describe("로그인과 쿠키", () => {
  let s: Server;
  let cookie = "";
  before(async () => {
    s = await start(loginOn());
  });
  after(() => s.stop());

  test("성공 응답과 쿠키 속성", async () => {
    const res = await login(s, a.id, a.password);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json(), { ok: true, user: a.id });
    cookie = jar(res);
    assert.ok(res.cookies.length);
    for (const value of res.cookies) {
      assert.match(value, /;\s*HttpOnly/i, value.split("=")[0]);
      assert.match(value, /;\s*SameSite=Strict/i);
      assert.match(value, /;\s*Path=\/(;|$)/i);
      assert.doesNotMatch(value, /;\s*Secure/i, "HTTP에서는 Secure 없음");
      const age = Number(value.match(/Max-Age=(\d+)/i)?.[1]);
      const until = Date.parse(value.match(/Expires=([^;]+)/i)?.[1] ?? "");
      const days = age ? age / 86400 : (until - Date.now()) / 86_400_000;
      assert.ok(days > 29.9 && days <= 30.01, `유지 기간 ${days}일`);
    }
    for (const secretValue of secrets)
      assert.ok(!cookie.includes(secretValue), "쿠키에 비밀값");
  });

  test("HTTPS 요청에는 Secure 쿠키", async () => {
    const res = await login(s, a.id, a.password, {
      "x-forwarded-proto": "https",
    });
    assert.equal(res.status, 200, res.text);
    for (const value of res.cookies) assert.match(value, /;\s*Secure/i);
  });

  test("로그인하면 config에 user가 있고 비밀값은 없다", async () => {
    const res = await s.send("GET", "/api/config", { cookie });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json().user, a.id);
    for (const value of secrets) assert.ok(!res.text.includes(value));
    assert.equal((await s.send("GET", "/", { cookie })).status, 200);
    assert.equal((await s.send("GET", "/developer", { cookie })).status, 200);
  });

  test("위조·잘린·변형한 쿠키는 거절한다", async () => {
    const [name, ...rest] = cookie.split("=");
    const value = rest.join("=");
    const flip = (at: number) =>
      value.slice(0, at) +
      (value[at] === "A" ? "B" : "A") +
      value.slice(at + 1);
    const positions = [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
      Math.min(value.length - 2, Math.floor((value.length * i) / 7)),
    );
    const forged = [
      "",
      "x",
      "null",
      a.id,
      "true",
      "a".repeat(value.length),
      value.slice(0, -1),
      value.slice(0, -8),
      value.slice(0, Math.floor(value.length / 2)),
      value.slice(1),
      value + "A",
      value + "." + value,
      ...positions.map(flip),
      // 서명을 비우거나 구분자 뒤를 버린 값
      value.slice(0, value.lastIndexOf(".") + 1),
      value.split(".")[0],
      encodeURIComponent(JSON.stringify({ user: a.id })),
      Buffer.from(JSON.stringify({ user: a.id })).toString("base64url"),
    ].filter((v) => v !== value);
    // 다른 ID로 바꾸되 서명은 그대로 둔다.
    const parts = decodeURIComponent(value).split(".");
    for (const [i, part] of parts.entries()) {
      if (part.includes(a.id))
        forged.push(parts.with(i, part.replace(a.id, b.id)).join("."));
      const decoded = Buffer.from(part, "base64url").toString("utf8");
      if (decoded.includes(a.id))
        forged.push(
          parts
            .with(
              i,
              Buffer.from(decoded.replace(a.id, b.id)).toString("base64url"),
            )
            .join("."),
        );
    }
    for (const bad of forged)
      await assertRejected(s, `${name}=${bad}`, `쿠키 "${bad.slice(0, 24)}…"`);
    await assertRejected(s, `other=${value}`, "이름만 바꾼 쿠키");
  });

  test("다른 비밀값의 서버에서 만든 쿠키는 거절한다", async () => {
    const other = await start(loginOn({ LOGIN_SECRET: newSecret() }));
    const foreign = await signIn(other, a);
    await other.stop();
    await assertRejected(s, foreign, "다른 LOGIN_SECRET");
  });

  test("만료는 서버가 검사한다", async () => {
    const day = 86_400_000;
    const fresh = await signIn(s, b);
    await s.clock(29 * day);
    const before30 = await s.send("GET", "/api/config", { cookie: fresh });
    assert.equal(before30.status, 200, "29일에는 유효");
    await s.clock(31 * day);
    await assertRejected(s, fresh, "31일 지난 쿠키");
    await s.clock(0);
  });

  test("로그아웃은 쿠키를 지운다", async () => {
    const mine = await signIn(s, c);
    const res = await s.send("POST", "/api/logout", { cookie: mine });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json(), { ok: true });
    const name = mine.split("=")[0];
    const cleared = res.cookies.find((v) => v.startsWith(name + "="));
    assert.ok(cleared, "로그인 쿠키를 지우는 Set-Cookie가 없음");
    assert.match(cleared, /Max-Age=0|Expires=Thu, 01 Jan 1970/i);
    await assertRejected(s, jar(res), "로그아웃 뒤의 쿠키");
  });

  test("다른 출처의 로그인 요청은 거절하고 쿠키를 주지 않는다", async () => {
    const { port } = new URL(s.origin);
    for (const origin of [
      "http://evil.example",
      "null",
      `http://127.0.0.1.evil.example:${port}`,
      `http://127.0.0.1:1`,
      "not-a-url",
    ]) {
      for (const contentType of ["application/json", "text/plain"]) {
        const res = await s.send("POST", "/api/login", {
          headers: { origin, "content-type": contentType },
          body: { id: a.id, password: a.password },
        });
        assert.equal(
          res.status,
          403,
          `${origin} ${contentType}: ${res.status}`,
        );
        assert.equal(res.cookies.length, 0, origin);
      }
    }
    const same = await login(s, a.id, a.password, { origin: s.origin });
    assert.equal(same.status, 200, same.text);
    const get = await s.send(
      "GET",
      `/api/login?id=${a.id}&password=${encodeURIComponent(a.password)}`,
    );
    assert.equal(get.cookies.length, 0, "GET으로는 로그인할 수 없다");
  });
});

describe("로그인 입력과 실패 응답", () => {
  test("없는 ID와 틀린 비밀번호를 구분해 주지 않는다", async () => {
    const s = await start(loginOn());
    const wrong = await login(s, a.id, "wrong-password");
    const unknown = await login(s, "nobody", "wrong-password");
    const cased = await login(s, a.id.toUpperCase(), a.password);
    assert.deepEqual(
      [wrong.status, unknown.status, cased.status],
      [401, 401, 401],
    );
    assert.equal(wrong.text, unknown.text);
    assert.equal(cased.text, unknown.text);
    for (const res of [wrong, unknown, cased]) {
      assert.match(res.json().error as string, /[가-힣]/);
      assert.equal(res.cookies.length, 0);
    }
    await s.stop();
  });

  test("형식이 틀린 요청은 400", async () => {
    const s = await start(loginOn());
    for (const body of [
      {},
      { id: a.id },
      { password: a.password },
      { id: "", password: a.password },
      { id: a.id, password: "" },
      { id: 1, password: a.password },
      { id: a.id, password: [a.password] },
      { id: [a.id], password: a.password },
      { id: { toString: a.id }, password: a.password },
      { id: "a".repeat(65), password: a.password },
      { id: a.id, password: "p".repeat(201) },
      "null",
      "[]",
      "{",
      "",
    ]) {
      const res = await s.send("POST", "/api/login", { body });
      assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 60)}`);
      assert.equal(res.cookies.length, 0);
    }
    await s.stop();
  });
});

/* ---------- 실패 제한 ---------- */
const minute = 60_000;
async function fail(
  s: Server,
  id: string,
  times: number,
  headers: (i: number) => Record<string, string> = () => ({}),
) {
  for (let i = 0; i < times; i++) {
    const res = await login(s, id, "wrong-" + i, headers(i));
    assert.equal(res.status, 401, `${id} ${i + 1}번째: ${res.status}`);
  }
}
function assertLimited(res: Reply) {
  assert.equal(res.status, 429, res.text);
  assert.match(res.json().error as string, /[가-힣]/);
  const wait = Number(res.headers["retry-after"]);
  assert.ok(wait > 0 && wait <= 600, "Retry-After " + wait);
  assert.equal(res.cookies.length, 0);
}

describe("연속 실패 제한", () => {
  test("5번 틀리면 맞는 비밀번호도 429, 다른 ID는 된다, 10분 뒤 풀린다", async () => {
    const s = await start(loginOn());
    await fail(s, a.id, 5);
    assertLimited(await login(s, a.id, "wrong"));
    assertLimited(await login(s, a.id, a.password));
    await signIn(s, b);
    await s.clock(9 * minute);
    assertLimited(await login(s, a.id, a.password));
    await s.clock(11 * minute);
    await signIn(s, a);
    await s.stop();
  });

  test("성공하면 그 조합의 횟수를 지운다", async () => {
    const s = await start(loginOn());
    for (let round = 0; round < 3; round++) {
      await fail(s, a.id, 4);
      await signIn(s, a);
    }
    await s.stop();
  });

  test("ID를 바꿔 가며 20번 틀려도 429", async () => {
    const s = await start(loginOn());
    for (let i = 0; i < 20; i++) await fail(s, "guess" + i, 1);
    assertLimited(await login(s, "guess20", "wrong"));
    assertLimited(await login(s, a.id, a.password));
    await s.stop();
  });

  test("접속 주소 헤더를 바꿔도 VERCEL이 아니면 같은 주소로 센다", async () => {
    const s = await start(loginOn());
    const forged = (i: number) => ({
      "x-real-ip": `203.0.113.${i}`,
      "x-forwarded-for": `198.51.100.${i}`,
      forwarded: `for=192.0.2.${i}`,
      "cf-connecting-ip": `192.0.2.${i}`,
      "true-client-ip": `192.0.2.${i}`,
    });
    await fail(s, a.id, 5, forged);
    assertLimited(await login(s, a.id, a.password, forged(99)));
    await s.stop();
  });

  test("동시에 보내도 비밀번호를 5번 넘게 시험할 수 없다", async () => {
    const s = await start(loginOn());
    const all = await Promise.all(
      Array.from({ length: 40 }, (_, i) => login(s, a.id, "wrong-" + i)),
    );
    const tried = all.filter((r) => r.status === 401).length;
    assert.ok(tried <= 5, `${tried}번 시험됨`);
    assert.equal(all.filter((r) => r.status === 429).length, 40 - tried);
    await s.stop();
  });

  test("429 중의 요청이 잠금을 피하거나 지우지 않는다", async () => {
    const s = await start(loginOn());
    await fail(s, a.id, 5);
    for (const password of [a.password, "x", a.password])
      assertLimited(await login(s, a.id, password));
    await s.send("POST", "/api/logout");
    assertLimited(await login(s, a.id, a.password));
    await s.stop();
  });

  test("VERCEL에서는 x-real-ip별로 세고 x-forwarded-for는 믿지 않는다", async () => {
    const redis = await fakeRedis();
    const s = await start(
      loginOn({
        VERCEL: "1",
        KV_REST_API_URL: redis.url,
        KV_REST_API_TOKEN: redis.token,
      }),
    );
    try {
      const from = (ip: string, other = "0") => ({
        "x-real-ip": ip,
        "x-forwarded-for": `198.51.100.${other}`,
      });
      await fail(s, a.id, 5, (i) => from("203.0.113.1", String(i)));
      assertLimited(
        await login(s, a.id, a.password, from("203.0.113.1", "200")),
      );
      const elsewhere = await login(s, a.id, a.password, from("203.0.113.2"));
      assert.equal(elsewhere.status, 200, "다른 주소의 같은 ID는 영향 없음");
    } finally {
      await s.stop();
      await redis.close();
    }
  });
});

/* ---------- 일정 격리와 저장 공간 ---------- */
describe("ID별 일정", () => {
  let s: Server;
  let data = "";
  let mine = "";
  let theirs = "";
  let trip: { threadId: string; runId: string };
  let legacy = "";
  let legacyTrip: { threadId: string };
  before(async () => {
    // 로그인을 켜기 전 tripmate 쿠키로 만든 일정
    const off = await start();
    data = off.data;
    legacy = jar(await off.send("GET", "/api/config"));
    legacyTrip = await generate(off, legacy);
    await off.stop();
    s = await start(loginOn(), data);
  });
  after(() => s.stop());

  test("옛 tripmate 쿠키만으로는 아무것도 할 수 없다", async () => {
    await assertRejected(s, legacy, "옛 쿠키");
    await assertUnauthorized(
      await s.send("GET", "/api/travel/" + legacyTrip.threadId, {
        cookie: legacy,
      }),
      "옛 일정",
    );
  });

  test("로그인하면 옛 tripmate 쿠키의 일정은 보이지 않는다", async () => {
    mine = await signIn(s, a);
    theirs = await signIn(s, b);
    trip = await generate(s, mine);
    for (const cookie of [`${mine}; ${legacy}`, `${legacy}; ${mine}`]) {
      assert.deepEqual(await history(s, cookie), [trip.threadId]);
      const res = await s.send("GET", "/api/travel/" + legacyTrip.threadId, {
        cookie,
      });
      assert.equal(res.status, 404, res.text.slice(0, 100));
    }
  });

  test("다른 ID의 일정은 열기·수정·삭제할 수 없다", async () => {
    assert.deepEqual(await history(s, theirs), []);
    const change = { threadId: trip.threadId, message: "둘째 날 실내" };
    const stolen = `${theirs}; tripmate=${mine.split("=")[1]}`;
    for (const cookie of [theirs, stolen])
      for (const [method, target, body] of [
        ["GET", "/api/travel/" + trip.threadId, undefined],
        ["GET", "/api/workflow/" + trip.runId, undefined],
        ["POST", "/api/chat", { ...change, action: "chat" }],
        ["POST", "/api/travel/revise", { ...change, action: "chat" }],
        ["DELETE", "/api/travel/" + trip.threadId, undefined],
      ] as const) {
        const res = await s.send(method, target, { cookie, body });
        assert.equal(res.status, 404, `${method} ${target} → ${res.status}`);
      }
    assert.deepEqual(await history(s, mine), [trip.threadId]);
  });

  test("본인은 다른 기기에서 로그인해도 열고 고칠 수 있다", async () => {
    const phone = await signIn(s, a);
    assert.deepEqual(await history(s, phone), [trip.threadId]);
    ndjsonTrip(
      await s.send("POST", "/api/chat", {
        cookie: phone,
        body: {
          threadId: trip.threadId,
          action: "chat",
          message: "둘째 날 실내",
        },
      }),
    );
    assert.equal((await history(s, mine)).length, 2);
  });

  test("비밀값이나 비밀번호를 바꾸면 쿠키는 무효, 일정은 남는다", async () => {
    const rotated = await start(loginOn({ LOGIN_SECRET: newSecret() }), data);
    await assertRejected(rotated, mine, "LOGIN_SECRET 변경 전 쿠키");
    const again = await signIn(rotated, a);
    assert.ok((await history(rotated, again)).includes(trip.threadId));
    await rotated.stop();

    const changed = account(a.id);
    const s2 = await start(loginOn({ LOGIN_USERS: users(changed, b) }), data);
    await assertRejected(s2, mine, "비밀번호 변경 전 쿠키");
    assert.equal((await login(s2, a.id, a.password)).status, 401);
    assert.equal(
      (await s2.send("GET", "/api/config", { cookie: theirs })).status,
      200,
      "비밀번호를 안 바꾼 사람은 그대로",
    );
    const fresh = await signIn(s2, changed);
    assert.ok((await history(s2, fresh)).includes(trip.threadId));
    await s2.stop();
  });

  test("목록에서 빠진 ID의 쿠키와 로그인은 거절한다", async () => {
    const s2 = await start(loginOn({ LOGIN_USERS: users(b, c) }), data);
    await assertRejected(s2, mine, "삭제된 ID");
    await assertUnauthorized(
      await s2.send("GET", "/api/travel/" + trip.threadId, { cookie: mine }),
      "삭제된 ID의 일정",
    );
    assert.equal((await login(s2, a.id, a.password)).status, 401);
    await s2.stop();
  });

  // 파일 저장은 README대로 여러 서버가 폴더를 함께 쓰는 것을 지원하지 않는다.
  test("파일 저장: 다시 켠 서버에서도 같은 ID의 일정이 보인다", async () => {
    const made = await generate(s, mine);
    const second = await start(loginOn(), data);
    assert.ok((await history(second, mine)).includes(made.threadId));
    await second.stop();
  });

  test("Redis 저장: 두 서버에서 같은 ID의 일정을 함께 쓴다", async () => {
    const redis: FakeRedis = await fakeRedis();
    const env = loginOn({
      VERCEL: "1",
      KV_REST_API_URL: redis.url,
      KV_REST_API_TOKEN: redis.token,
    });
    const [one, two] = await Promise.all([start(env), start(env)]);
    try {
      const first = await signIn(one, a);
      const made = await generate(one, first);
      const other = await signIn(two, a);
      assert.deepEqual(await history(two, other), [made.threadId]);
      assert.deepEqual(await history(two, first), [made.threadId]);
      const stranger = await signIn(two, b);
      assert.deepEqual(await history(two, stranger), []);
      const res = await two.send("GET", "/api/travel/" + made.threadId, {
        cookie: stranger,
      });
      assert.equal(res.status, 404);
    } finally {
      await Promise.all([one.stop(), two.stop()]);
      await redis.close();
    }
  });
});

/* ---------- 설정 오류 ---------- */
describe("설정이 하나만 있거나 깨지면 모두 막고 503", () => {
  const [, salt, hash] = a.entry.split(":");
  const short = (n: number) => randomBytes(n).toString("base64url");
  const broken: [string, Record<string, string>][] = [
    ["LOGIN_USERS만", { LOGIN_USERS: a.entry }],
    ["LOGIN_SECRET만", { LOGIN_SECRET: secret }],
    ["짧은 SECRET(31자)", { LOGIN_SECRET: "s".repeat(31) }],
    ["빈 목록", { LOGIN_USERS: "," }],
    ["공백만", { LOGIN_USERS: "   " }],
    ["중복 ID", { LOGIN_USERS: `${a.entry},${a.entry}` }],
    ["끝 쉼표", { LOGIN_USERS: a.entry + "," }],
    ["짧은 salt", { LOGIN_USERS: `user-a:${short(8)}:${hash}` }],
    ["짧은 hash", { LOGIN_USERS: `user-a:${salt}:${short(16)}` }],
    ["패딩", { LOGIN_USERS: `user-a:${salt}==:${hash}=` }],
    [
      "base64url이 아닌 문자",
      { LOGIN_USERS: `user-a:${salt}:!${hash.slice(1)}` },
    ],
    ["필드 부족", { LOGIN_USERS: `user-a:${hash}` }],
    ["필드 초과", { LOGIN_USERS: a.entry + ":x" }],
    ["대문자 ID", { LOGIN_USERS: `User:${salt}:${hash}` }],
    ["한 글자 ID", { LOGIN_USERS: `a:${salt}:${hash}` }],
    ["하나만 틀린 계정", { LOGIN_USERS: a.entry + ",broken" }],
  ];
  for (const [name, settings] of broken)
    test(name, async () => {
      const only = name.endsWith("만") && name.startsWith("LOGIN_");
      const s = await start(only ? settings : { ...loginOn(), ...settings });
      try {
        const open: string[] = [];
        for (const [method, target, body] of [
          ["GET", "/", undefined],
          ["GET", "/developer", undefined],
          ["GET", "/api/config", undefined],
          ["GET", "/api/knowledge", undefined],
          ["POST", "/api/travel/generate", family()],
          ["POST", "/api/login", { id: a.id, password: a.password }],
        ] as const) {
          const res = await s.send(method, target, { body });
          if (res.status !== 503 || res.cookies.length)
            open.push(`${method} ${target} → ${res.status}`);
          for (const value of secrets)
            assert.ok(!res.text.includes(value), "응답에 비밀값");
        }
        assert.deepEqual(open, []);
      } finally {
        await s.stop();
      }
    });
});

/* ---------- 로그인 꺼짐 ---------- */
describe("LOGIN 설정이 없으면 지금과 같다", () => {
  let s: Server;
  before(async () => {
    s = await start();
  });
  after(() => s.stop());

  test("로그인한 사람의 공간 이름을 tripmate 쿠키에 적어도 열리지 않는다", async () => {
    const on = await start(loginOn());
    const trip = await generate(on, await signIn(on, a));
    await on.stop();
    const off = await start({}, on.data);
    for (const value of [`login:${a.id}`, `login%3A${a.id}`]) {
      const cookie = "tripmate=" + value;
      const url = "/api/travel/" + trip.threadId;
      assert.equal((await off.send("GET", url, { cookie })).status, 404);
      assert.equal((await off.send("DELETE", url, { cookie })).status, 401);
      assert.deepEqual(await history(off, cookie), []);
    }
    await off.stop();
  });

  test("화면과 API가 로그인 없이 열리고 tripmate 쿠키를 쓴다", async () => {
    for (const target of ["/", "/developer"])
      assert.equal((await s.send("GET", target)).status, 200, target);
    const res = await s.send("GET", "/api/config");
    assert.equal(res.status, 200);
    assert.match(res.cookies.join(), /tripmate=[0-9a-f-]{36};/);
    const cookie = jar(res);
    const made = await generate(s, cookie);
    assert.deepEqual(await history(s, cookie), [made.threadId]);
    assert.equal((await s.send("GET", "/api/knowledge")).status, 200);
    assert.equal(
      (await s.send("DELETE", "/api/travel/" + made.threadId, { cookie }))
        .status,
      200,
    );
  });

  test("config의 user는 null", async () => {
    const body = (await s.send("GET", "/api/config")).json();
    assert.ok("user" in body, "user 필드가 없음");
    assert.equal(body.user, null);
  });
});

/* ---------- next: 실제 브라우저 ---------- */
describe("로그인 뒤 next 이동", () => {
  let s: Server;
  let browser: Browser;
  before(async () => {
    s = await start(loginOn());
    browser = await chromium.launch(
      process.platform === "win32" ? { channel: "msedge" } : {},
    );
  });
  after(async () => {
    await browser?.close();
    await s.stop();
  });

  async function visit(next: string) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const outside: string[] = [];
    await context.route(
      (url) => url.hostname !== "127.0.0.1",
      (route) => {
        outside.push(route.request().url());
        return route.fulfill({ body: "outside" });
      },
    );
    page.on("dialog", (dialog) => {
      outside.push("dialog " + dialog.message());
      void dialog.dismiss();
    });
    await page.goto(`${s.origin}/login?next=${next}`);
    const password = page.locator('input[type="password"]');
    await password.waitFor({ timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await page
      .locator('input:not([type="password"]):not([type="hidden"])')
      .first()
      .fill(a.id);
    await password.fill(a.password);
    await password.press("Enter");
    await page.waitForURL((url) => url.pathname !== "/login", {
      timeout: 15_000,
    });
    await page.waitForLoadState("networkidle");
    const url = new URL(page.url());
    await context.close();
    return { url, outside };
  }

  test("같은 사이트의 경로로는 돌아간다", async () => {
    const { url } = await visit(encodeURIComponent("/developer?tab=rag"));
    assert.equal(url.origin, s.origin);
    assert.equal(url.pathname, "/developer");
  });

  test("외부 주소와 속임 주소로는 가지 않는다", async () => {
    const failed: string[] = [];
    for (const next of [
      "https://evil.example/",
      "//evil.example/",
      "///evil.example/",
      "/\\evil.example",
      "\\\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      " //evil.example",
      "https:evil.example",
      "@evil.example",
      "javascript:alert(1)",
      "data:text/html,x",
      "/%2F%2Fevil.example",
    ]) {
      const { url, outside } = await visit(encodeURIComponent(next));
      if (url.origin !== s.origin || outside.length)
        failed.push(`${JSON.stringify(next)} → ${url.href} ${outside.join()}`);
    }
    assert.deepEqual(failed, []);
  });
});

/* ---------- 마지막: 로그 ---------- */
test("서버 로그에 비밀번호, 해시, 비밀값이 없다", () => {
  assert.ok(outputs.length > 0);
  for (const output of outputs)
    for (const value of secrets)
      assert.ok(!output().includes(value), "로그에 비밀값이 있음");
});
