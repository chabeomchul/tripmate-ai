// 로그인: 설정 오류, 쿠키, 실패 제한, 화면 이동, 일정 공간, 계정 생성 명령.
// 계정은 모두 이 파일에서 만든 가짜다.
import { generate, get, post, remove, session } from "./api";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { userEntry } from "../src/lib/login";
import { config as matcher, proxy } from "../src/proxy";
import { fakeRedis, type FakeRedis } from "./fake-redis";
import { family } from "./helpers";

const minute = 60_000;
const secret = "fake-login-secret-0123456789-abcdef";
const password = "fake-password-하나";
let users = "";
let redis: FakeRedis;
/** 실패 횟수는 프로세스 메모리에 남으므로 시험마다 시각을 충분히 뒤로 옮긴다. */
let clock = Date.now();

before(async () => {
  redis = await fakeRedis();
  users = [
    await userEntry("kim", password),
    await userEntry("lee", "fake-password-둘"),
  ].join(",");
});
after(() => redis.close());
beforeEach(() => {
  clock += 60 * minute;
  mock.timers.enable({ apis: ["Date"], now: clock });
  redis.reset();
  process.env.LOGIN_USERS = users;
  process.env.LOGIN_SECRET = secret;
  process.env.ENABLE_MOCK_MODE = "true";
});
afterEach(() => {
  mock.timers.reset();
  for (const name of [
    "LOGIN_USERS",
    "LOGIN_SECRET",
    "ENABLE_MOCK_MODE",
    "VERCEL",
    "KV_REST_API_URL",
    "KV_REST_API_TOKEN",
  ])
    delete process.env[name];
});
function connectRedis() {
  process.env.VERCEL = "1";
  process.env.KV_REST_API_URL = redis.url;
  process.env.KV_REST_API_TOKEN = redis.token;
}
const attempt = (id: unknown, pass: unknown, headers = {}) =>
  post("login", { id, password: pass }, "", headers);
async function login(id = "kim", pass = password) {
  const res = await attempt(id, pass);
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie")!.split(";")[0];
}
const visit = (url: string, init: { method?: string; cookie?: string } = {}) =>
  proxy(
    new NextRequest("http://localhost" + url, {
      method: init.method,
      headers: { cookie: init.cookie ?? "" },
    }),
  );
const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";

test("두 변수가 없으면 로그인 없이 지금처럼 동작한다", async () => {
  process.env.LOGIN_USERS = "";
  delete process.env.LOGIN_SECRET;
  assert.ok(passed(visit("/")));
  assert.ok(passed(visit("/api/config")));
  const cookie = await session();
  assert.match(cookie, /^tripmate=/);
  assert.equal((await (await get("config", cookie)).json()).user, null);
});

test("하나만 있거나 형식이 틀리면 화면과 API를 모두 503으로 막는다", async () => {
  const [kim, lee] = users.split(",");
  const [, salt, hash] = kim.split(":");
  const wrong: [string, string][] = [
    [users, ""],
    ["", secret],
    [users, "s".repeat(31)],
    [",", secret],
    [`${kim},`, secret],
    [`${kim},${kim}`, secret],
    [`${kim}, ${lee}`, secret],
    [`Kim:${salt}:${hash}`, secret],
    [`k:${salt}:${hash}`, secret],
    [`kim:${salt.slice(1)}:${hash}`, secret],
    [`kim:${salt}:${hash}AA`, secret],
    [`kim:${salt}:${hash}=`, secret],
    [`kim:${salt}`, secret],
    [`${kim}:extra`, secret],
  ];
  for (const [i, [list, key]] of wrong.entries()) {
    process.env.LOGIN_USERS = list;
    process.env.LOGIN_SECRET = key;
    for (const res of [
      visit("/"),
      visit("/login"),
      visit("/api/config"),
      await get("config", ""),
      await attempt("kim", password),
      await remove("travel/x"),
    ]) {
      assert.equal(res.status, 503, `${i}번째 설정`);
      const text = await res.text();
      assert.match(text, /LOGIN_USERS/);
      assert.ok(!text.includes(hash) && !text.includes(secret));
    }
  }
});

test("로그인하면 30일 쿠키를 받고 config에 ID가 나온다", async () => {
  const res = await attempt("kim", password);
  assert.deepEqual(await res.json(), { ok: true, user: "kim" });
  const header = res.headers.get("set-cookie")!;
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=strict/i);
  assert.match(header, /Max-Age=2592000/i);
  assert.match(header, /Path=\//i);
  assert.doesNotMatch(header, /Secure/i);
  const secure = await attempt("kim", password, {
    "x-forwarded-proto": "https",
  });
  assert.match(secure.headers.get("set-cookie")!, /Secure/i);

  const cookie = header.split(";")[0];
  const config = await get("config", cookie);
  assert.equal((await config.json()).user, "kim");
  assert.equal(config.headers.get("set-cookie"), null);
  assert.ok(passed(visit("/", { cookie })));
});

test("없는 ID와 틀린 비밀번호의 응답이 같다", async () => {
  const answers = [];
  for (const [id, pass] of [
    ["kim", "wrong"],
    ["nobody", "wrong"],
    ["KIM", password],
  ]) {
    const res = await attempt(id, pass);
    assert.equal(res.headers.get("set-cookie"), null);
    answers.push([res.status, await res.text()]);
  }
  assert.equal(answers[0][0], 401);
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(answers[2], answers[0]);
});

test("형식이 틀린 로그인은 400이고 횟수에 넣지 않는다", async () => {
  for (let i = 0; i < 6; i++)
    for (const [id, pass] of [
      ["", "x"],
      ["kim", ""],
      ["kim", 1],
      [null, "x"],
      ["k".repeat(65), "x"],
      ["kim", "x".repeat(201)],
    ])
      assert.equal((await attempt(id, pass)).status, 400);
  assert.equal((await post("login", null)).status, 400);
  await login();
});

test("로그인하지 않으면 모든 API가 401이다", async () => {
  const answers = [
    await get("config", ""),
    await get("knowledge", "tripmate=" + crypto.randomUUID()),
    await get("login", ""),
    await post("travel/generate", family()),
    await post("logout", {}),
    await remove("travel/x"),
    visit("/api/config"),
    visit("/api/login"),
  ];
  for (const res of answers) {
    assert.equal(res.status, 401);
    assert.equal((await res.json()).loginRequired, true);
  }
  assert.ok(passed(visit("/api/login", { method: "POST" })));
});

test("꾸미거나 만료되거나 계정이 바뀐 쿠키는 받지 않는다", async () => {
  const cookie = await login();
  const works = async (value = cookie) =>
    (await get("config", value)).status === 200 &&
    passed(visit("/", { cookie: value }));
  assert.ok(await works());

  const [id, expires, signature] = cookie.split("=")[1].split(".");
  const forge = (...parts: string[]) => "tripmate_login=" + parts.join(".");
  assert.equal(await works(forge("lee", expires, signature)), false);
  assert.equal(
    await works(forge(id, String(Number(expires) + 1), signature)),
    false,
  );
  assert.equal(await works(forge(id, expires, "")), false);
  assert.equal(await works(forge(id, expires)), false);
  assert.equal(await works(cookie + ".x"), false);

  const [kim, lee] = users.split(",");
  process.env.LOGIN_USERS = lee;
  assert.equal(await works(), false, "목록에서 빠진 ID");
  process.env.LOGIN_USERS = `${await userEntry("kim", password)},${lee}`;
  assert.equal(await works(), false, "비밀번호를 다시 정함");
  process.env.LOGIN_USERS = `${lee},${kim}`;
  assert.ok(await works(), "순서만 바뀜");
  process.env.LOGIN_SECRET = secret + "x";
  assert.equal(await works(), false, "서명 값이 바뀜");
  process.env.LOGIN_SECRET = secret;

  mock.timers.setTime(clock + 30 * 24 * 60 * minute - 1000);
  assert.ok(await works());
  mock.timers.setTime(clock + 30 * 24 * 60 * minute + 1000);
  assert.equal(await works(), false, "만료");
});

test("로그아웃은 쿠키를 지우고, 다른 사이트의 요청은 거절한다", async () => {
  const cookie = await login();
  const res = await post("logout", {}, cookie);
  assert.deepEqual(await res.json(), { ok: true });
  assert.match(res.headers.get("set-cookie")!, /^tripmate_login=;.*Max-Age=0/i);
  const evil = { origin: "https://evil.example", host: "localhost" };
  assert.equal((await post("logout", {}, cookie, evil)).status, 403);
  assert.equal((await attempt("kim", password, evil)).status, 403);
});

test("화면은 /login으로 보내고 돌아갈 주소는 같은 사이트의 경로다", () => {
  const next = (url: string) => {
    const res = visit(url);
    assert.equal(res.status, 307);
    const to = new URL(res.headers.get("location")!);
    assert.equal(to.origin + to.pathname, "http://localhost/login");
    return to.searchParams.get("next")!;
  };
  assert.equal(next("/"), "/");
  assert.equal(next("/developer?tab=a&_rsc=123"), "/developer?tab=a");
  for (const path of ["//evil.example/x", "/\\evil.example", "///evil.example"])
    assert.equal(
      new URL(next(path), "http://localhost").origin,
      "http://localhost",
    );
  assert.ok(passed(visit("/login?next=/developer")));
});

test("정적 파일만 proxy를 거치지 않는다", () => {
  const matches = (url: string) =>
    unstable_doesMiddlewareMatch({ config: matcher, nextConfig: {}, url });
  for (const url of ["/", "/developer", "/login", "/api/config", "/api/x.svg"])
    assert.ok(matches(url), url);
  for (const url of ["/_next/static/a.js", "/icon.svg", "/jeju-sea.svg"])
    assert.ok(!matches(url), url);
});

for (const kind of ["메모리", "Redis"]) {
  const store = () => kind === "Redis" && connectRedis();
  // 가짜 Redis도 같은 프로세스의 시각을 쓴다.
  const wait = (ms: number) => mock.timers.tick(ms);
  // Redis일 때만 VERCEL=1이라 주소를 구분한다.
  const from = (ip: string) => ({ "x-real-ip": ip });

  test(`${kind}: 같은 ID를 5번 틀리면 10분 동안 맞는 비밀번호도 429`, async () => {
    store();
    for (let i = 0; i < 5; i++)
      assert.equal(
        (await attempt("kim", "wrong", from("1.1.1.1"))).status,
        401,
      );
    const blocked = await attempt("kim", password, from("1.1.1.1"));
    assert.equal(blocked.status, 429);
    const seconds = Number(blocked.headers.get("retry-after"));
    assert.ok(seconds > 590 && seconds <= 600, String(seconds));
    assert.equal(
      (await attempt("lee", "fake-password-둘", from("1.1.1.1"))).status,
      200,
      "다른 ID",
    );
    wait(9 * minute);
    assert.equal((await attempt("kim", password, from("1.1.1.1"))).status, 429);
    wait(minute + 1000);
    assert.equal((await attempt("kim", password, from("1.1.1.1"))).status, 200);
  });

  test(`${kind}: 한꺼번에 보내도 5번까지만 확인한다`, async () => {
    store();
    const all = await Promise.all(
      Array.from({ length: 12 }, () => attempt("kim", "wrong")),
    );
    assert.equal(all.filter((r) => r.status === 401).length, 5);
    assert.equal(all.filter((r) => r.status === 429).length, 7);
    assert.ok(
      all.every((r) => r.status === 401 || r.headers.get("retry-after")),
    );
  });

  test(`${kind}: 성공하면 그 ID의 횟수를 지운다`, async () => {
    store();
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) await attempt("kim", "wrong");
      assert.equal((await attempt("kim", password)).status, 200);
    }
  });

  test(`${kind}: 10분이 지난 실패는 세지 않는다`, async () => {
    store();
    await attempt("kim", "wrong");
    wait(6 * minute);
    for (let i = 0; i < 3; i++) await attempt("kim", "wrong");
    wait(5 * minute);
    assert.equal((await attempt("kim", "wrong")).status, 401, "최근 4번째");
    assert.equal((await attempt("kim", "wrong")).status, 401, "최근 5번째");
    assert.equal((await attempt("kim", password)).status, 429);
  });

  test(`${kind}: ID를 바꿔 가며 20번 틀려도 429`, async () => {
    store();
    for (let i = 0; i < 20; i++)
      assert.equal((await attempt(`user${i}`, "wrong")).status, 401);
    assert.equal((await attempt("kim", password)).status, 429);
  });
}

test("Vercel에서는 접속 주소마다 따로 세고, 밖에서는 헤더를 믿지 않는다", async () => {
  const wrong = (ip: string) => attempt("kim", "wrong", { "x-real-ip": ip });
  for (let i = 0; i < 5; i++) await wrong(`2.2.2.${i}`);
  assert.equal((await wrong("2.2.2.9")).status, 429);
  connectRedis();
  for (let i = 0; i < 5; i++) await wrong("3.3.3.3");
  assert.equal((await wrong("3.3.3.3")).status, 429);
  assert.equal(
    (await attempt("kim", password, { "x-real-ip": "4.4.4.4" })).status,
    200,
  );
  const names = redis.log.flat().join(" ");
  assert.doesNotMatch(names, /3\.3\.3\.3|kim|wrong/);
});

test("Redis에 연결하지 못하면 로그인을 열어 두지 않는다", async () => {
  connectRedis();
  redis.setDown(true);
  const res = await attempt("kim", password);
  assert.equal(res.status, 500);
  assert.equal(res.headers.get("set-cookie"), null);
});

for (const kind of ["파일", "Redis"])
  test(`${kind}: 일정은 ID를 따라가고 다른 ID나 tripmate 쿠키로는 볼 수 없다`, async () => {
    if (kind === "Redis") connectRedis();
    const pc = await login();
    const { trip } = await generate(pc, family());
    const titles = async (cookie: string) =>
      (await (await get("config", cookie)).json()).history.map(
        (run: { threadId: string }) => run.threadId,
      );
    const lee = await login("lee", "fake-password-둘");
    assert.deepEqual(await titles(await login()), [trip.threadId], "다른 기기");
    assert.deepEqual(await titles(lee), []);
    const guess = lee + "; tripmate=login:kim";
    assert.deepEqual(await titles(guess), []);
    assert.equal((await get("travel/" + trip.threadId, guess)).status, 404);
    assert.equal((await remove("travel/" + trip.threadId, guess)).status, 404);

    process.env.LOGIN_SECRET = secret + "-changed";
    process.env.LOGIN_USERS = await userEntry("kim", "새 비밀번호");
    assert.deepEqual(await titles(await login("kim", "새 비밀번호")), [
      trip.threadId,
    ]);

    // 로그인을 꺼도 쿠키에 공간 이름을 적어 남의 일정을 열 수 없다.
    delete process.env.LOGIN_SECRET;
    delete process.env.LOGIN_USERS;
    for (const value of ["login:kim", "login%3Akim"]) {
      const cookie = "tripmate=" + value;
      assert.deepEqual(await titles(cookie), []);
      assert.equal((await get("travel/" + trip.threadId, cookie)).status, 404);
      assert.equal(
        (await remove("travel/" + trip.threadId, cookie)).status,
        401,
      );
    }
  });

test("계정 생성 명령은 git에서 제외된 곳에만 저장하고 비밀번호를 출력하지 않는다", async (t) => {
  mock.timers.reset();
  const root = mkdtempSync(path.join(tmpdir(), "tripmate-logins-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
  writeFileSync(path.join(root, ".gitignore"), "private/\n*.env\n");
  const run = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/make-logins.ts", ...args],
      { encoding: "utf8" },
    );
    return { status, output: stdout + stderr };
  };
  const open = path.join(root, "open");
  const refused = run("--out", open, "kim");
  assert.equal(refused.status, 1);
  assert.match(refused.output, /제외되지 않는/);
  assert.equal(existsSync(open), false);

  const folder = path.join(root, "private", "logins");
  for (const ids of [[], ["Kim"], ["kim", "kim"]])
    assert.equal(run("--out", folder, ...ids).status, 1);
  assert.equal(existsSync(folder), false);

  const made = run("--out", folder, "kim", "lee");
  assert.equal(made.status, 0, made.output);
  const people = readFileSync(path.join(folder, "logins.txt"), "utf8");
  const env = readFileSync(path.join(folder, "logins.env"), "utf8");
  const passwords = [...people.matchAll(/비밀번호: (.+)/g)].map((m) => m[1]);
  assert.equal(passwords.length, 2);
  assert.notEqual(passwords[0], passwords[1]);
  for (const value of passwords) {
    assert.match(value, /^([a-hjkmnp-z2-9]{4}-){4}[a-hjkmnp-z2-9]{4}$/);
    assert.ok(!made.output.includes(value) && !env.includes(value));
  }
  const settings = Object.fromEntries(
    env
      .trim()
      .split("\n")
      .map((line) => line.split("=")),
  );
  for (const value of Object.values(settings))
    assert.ok(!made.output.includes(value as string));
  assert.doesNotMatch(env, /\$/);
  Object.assign(process.env, settings);
  await login("lee", passwords[1]);

  assert.equal(run("--out", folder, "kim").status, 1, "덮어쓰지 않음");
  assert.equal(readFileSync(path.join(folder, "logins.env"), "utf8"), env);
});
