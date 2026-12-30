import { storageKind } from "@/lib/config";
import { hash } from "@/lib/storage";
import { command, pipeline, transaction } from "@/lib/store/redis-client";

const windowMs = 10 * 60 * 1000;
/** 같은 접속 주소와 ID */
const pairLimit = 5;
/** ID와 관계없이 같은 접속 주소 */
const addressLimit = 20;

/** 키마다 최근 시도의 시각을 세고, 한도에 이르면 잠근다. */
type Counter = {
  /** 가장 오래 남은 잠금(ms). 없으면 0 */
  lockedFor(keys: string[]): Promise<number>;
  /** 시도를 먼저 적고, 그 시도를 포함한 최근 횟수를 돌려준다. */
  add(keys: string[], attempt: string): Promise<number[]>;
  undo(keys: string[], attempt: string): Promise<void>;
  lock(keys: string[]): Promise<void>;
  clear(key: string): Promise<void>;
};

const attemptsKey = (key: string) => `tripmate:v1:login:${key}`;
const lockKey = (key: string) => `tripmate:v1:login-lock:${key}`;
const redisCounter: Counter = {
  async lockedFor(keys) {
    const left = await pipeline(
      keys.map((key) => ["PTTL", lockKey(key)]),
      { retry: true },
    );
    return Math.max(0, ...left.map(Number));
  },
  async add(keys, attempt) {
    const now = Date.now();
    const results = await transaction(
      keys.flatMap((key) => [
        ["ZREMRANGEBYSCORE", attemptsKey(key), "-inf", now - windowMs],
        ["ZADD", attemptsKey(key), now, attempt],
        ["PEXPIRE", attemptsKey(key), windowMs],
        ["ZCARD", attemptsKey(key)],
      ]),
      { retry: true },
    );
    return keys.map((_, i) => Number(results[i * 4 + 3]));
  },
  async undo(keys, attempt) {
    await pipeline(
      keys.map((key) => ["ZREM", attemptsKey(key), attempt]),
      { retry: true },
    );
  },
  async lock(keys) {
    await pipeline(
      keys.map((key) => ["SET", lockKey(key), 1, "PX", windowMs]),
      { retry: true },
    );
  },
  async clear(key) {
    await command(["DEL", attemptsKey(key)], { retry: true });
  },
};

const attempts = new Map<string, Map<string, number>>();
const locks = new Map<string, number>();
const memoryCounter: Counter = {
  async lockedFor(keys) {
    const now = Date.now();
    for (const [key, until] of locks) if (until <= now) locks.delete(key);
    return Math.max(0, ...keys.map((key) => (locks.get(key) ?? now) - now));
  },
  async add(keys, attempt) {
    const now = Date.now();
    for (const [key, times] of attempts) {
      for (const [id, at] of times) if (at <= now - windowMs) times.delete(id);
      if (!times.size) attempts.delete(key);
    }
    return keys.map((key) => {
      const times = attempts.get(key) ?? new Map<string, number>();
      attempts.set(key, times.set(attempt, now));
      return times.size;
    });
  },
  async undo(keys, attempt) {
    for (const key of keys) attempts.get(key)?.delete(attempt);
  },
  async lock(keys) {
    for (const key of keys) locks.set(key, Date.now() + windowMs);
  },
  async clear(key) {
    attempts.delete(key);
  },
};

/**
 * Vercel만 x-real-ip를 직접 채워 준다. 다른 곳에서는 누구나 헤더를 꾸밀 수 있어 믿지 않고
 * 모두 같은 주소로 센다.
 */
const address = (headers: Headers) =>
  (process.env.VERCEL === "1" && headers.get("x-real-ip")?.trim()) || "shared";

/**
 * 비밀번호를 확인하기 전에 시도를 먼저 센다. 나중에 세면 한꺼번에 보낸 요청이 모두 한도를 피한다.
 * 결과는 성공 여부, 또는 다시 시도할 때까지 남은 초(retryAfter)다.
 */
export async function limited(
  headers: Headers,
  id: string,
  check: () => Promise<boolean>,
): Promise<{ ok: boolean } | { retryAfter: number }> {
  const counter = storageKind() === "redis" ? redisCounter : memoryCounter;
  const from = address(headers);
  const pair = `pair:${hash(JSON.stringify([from, id]))}`;
  const whole = `address:${hash(from)}`;
  const keys = [pair, whole];
  const left = await counter.lockedFor(keys);
  if (left > 0) return { retryAfter: Math.ceil(left / 1000) };

  const attempt = crypto.randomUUID();
  const [pairCount, addressCount] = await counter.add(keys, attempt);
  if (pairCount > pairLimit || addressCount > addressLimit) {
    // 먼저 온 시도들이 아직 확인 중이거나 방금 잠갔다. 이 시도는 확인하지 않았으니 세지 않는다.
    await counter.undo(keys, attempt);
    const locked = await counter.lockedFor(keys);
    return { retryAfter: Math.max(1, Math.ceil(locked / 1000)) };
  }
  if (await check()) {
    await counter.undo([whole], attempt);
    await counter.clear(pair);
    return { ok: true };
  }
  const full = [
    ...(pairCount === pairLimit ? [pair] : []),
    ...(addressCount === addressLimit ? [whole] : []),
  ];
  if (full.length) await counter.lock(full);
  return { ok: false };
}
