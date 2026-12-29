// 저장소 시험이 믿는 가짜 Redis 서버 자체를 확인한다.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { fakeRedis, type FakeRedis } from "./fake-redis";

let redis: FakeRedis;
before(async () => {
  redis = await fakeRedis();
});
after(() => redis.close());
beforeEach(() => redis.reset());

async function request(body: unknown, path = "", token = redis.token) {
  const res = await fetch(redis.url + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const run = async (...command: (string | number)[]) =>
  (await request(command)).body;

test("REST 형식: result, error, pipeline, multi-exec, 인증", async () => {
  assert.deepEqual(await run("SET", "a", "1"), { result: "OK" });
  assert.deepEqual(await run("GET", "a"), { result: "1" });
  assert.match((await run("NOPE")).error, /지원하지 않는/);
  for (const path of ["/pipeline", "/multi-exec"])
    assert.deepEqual(
      (
        await request(
          [
            ["INCR", "n" + path],
            ["GET", "missing"],
          ],
          path,
        )
      ).body,
      [{ result: 1 }, { result: null }],
    );
  assert.equal((await request(["GET", "a"], "", "wrong")).status, 401);
});

test("만료와 SET NX EX", async () => {
  assert.deepEqual(await run("SET", "lock", "a", "NX", "EX", 10), {
    result: "OK",
  });
  assert.deepEqual(await run("SET", "lock", "b", "NX", "EX", 10), {
    result: null,
  });
  redis.advance(9000);
  assert.deepEqual(await run("TTL", "lock"), { result: 1 });
  redis.advance(1000);
  assert.deepEqual(await run("GET", "lock"), { result: null });
  assert.deepEqual(await run("SET", "lock", "b", "NX", "PX", 10000), {
    result: "OK",
  });
});

test("소유자만 잠금을 지우고 늘린다", async () => {
  const release = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;
  const extend = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) end return 0`;
  await run("SET", "lock", "me", "EX", 10);
  assert.deepEqual(await run("EVAL", release, 1, "lock", "other"), {
    result: 0,
  });
  assert.deepEqual(await run("EVAL", extend, 1, "lock", "me", 60000), {
    result: 1,
  });
  assert.deepEqual(await run("TTL", "lock"), { result: 60 });
  assert.deepEqual(await run("EVAL", release, 1, "lock", "me"), { result: 1 });
  assert.match((await run("EVAL", "return 1", 0)).error, /모르는 스크립트/);
});

test("모음 자료와 실패 주입", async () => {
  await run("ZADD", "z", 2, "b", 1, "a");
  assert.deepEqual(await run("ZRANGE", "z", 0, -1), { result: ["a", "b"] });
  assert.deepEqual(await run("ZREMRANGEBYSCORE", "z", "-inf", 1), {
    result: 1,
  });
  await run("HSET", "h", "f", "v");
  assert.deepEqual(await run("HGETALL", "h"), { result: ["f", "v"] });
  await run("SADD", "s", "x", "x");
  assert.deepEqual(await run("SMEMBERS", "s"), { result: ["x"] });
  assert.match((await run("GET", "s")).error, /WRONGTYPE/);
  redis.failWhen(([name]) => name === "SET");
  assert.ok((await run("SET", "a", "1")).error);
  assert.deepEqual(await run("PING"), { result: "PONG" });
  const both = [
    ["SET", "t1", "1"],
    ["SET", "t2", "2"],
  ];
  redis.failWhen(([, key]) => key === "t2");
  assert.match((await request(both, "/multi-exec")).body.error, /EXECABORT/);
  assert.deepEqual(await run("EXISTS", "t1"), { result: 0 });
  redis.setDown(true);
  assert.equal((await request(["PING"])).status, 500);
});
