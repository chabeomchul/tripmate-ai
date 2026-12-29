// Upstash Redis REST를 흉내 내는 메모리 서버. 실제 저장소에는 연결하지 않는다.
// 지원하지 않는 명령이나 스크립트는 조용히 성공시키지 않고 {error}로 답한다.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Value = string | Set<string> | Map<string, string> | Map<string, number>;
type Entry = { value: Value; expiresAt?: number };
export type Command = string[];
type Reply = string | number | null | Reply[];
/** true를 돌려주면 그 명령을 실패시킨다. */
export type Failure = (command: Command) => boolean;
/** EVAL의 Lua를 실행할 수 없으므로 스크립트를 알아보고 같은 일을 하는 함수를 등록한다. */
export type Script = {
  matches: (lua: string) => boolean;
  run: (
    keys: string[],
    args: string[],
    call: (...command: Command) => Reply,
  ) => Reply;
};

/** Upstash 무료의 요청 한 건 한도 */
const requestLimit = 10 * 1024 * 1024;

/** 값이 ARGV[1]과 같을 때만 지우거나 만료를 늘리는, 잠금 소유자용 스크립트 */
const ownerScripts: Script[] = [
  ["del", /["']del["']/i],
  ["pexpire", /["']pexpire["']/i],
  ["expire", /["']expire["']/i],
].map(([name, pattern]) => ({
  matches: (lua) =>
    /["']get["']/i.test(lua) &&
    /==\s*ARGV\[1\]/.test(lua) &&
    (pattern as RegExp).test(lua),
  run: ([key], [owner, ttl], call) =>
    call("GET", key) === owner
      ? call(name as string, key, ...(name === "del" ? [] : [ttl]))
      : 0,
}));

export async function fakeRedis(token = "test-only-token") {
  const data = new Map<string, Entry>();
  const scripts = [...ownerScripts];
  const log: Command[] = [];
  let offset = 0;
  let failure: Failure | undefined;
  let down = false;
  let largestRequest = 0;
  const now = () => Date.now() + offset;

  function entry(key: string) {
    const found = data.get(key);
    if (found?.expiresAt !== undefined && found.expiresAt <= now()) {
      data.delete(key);
      return undefined;
    }
    return found;
  }
  function read<T extends Value>(key: string, type: (v: Value) => boolean) {
    const found = entry(key);
    if (found && !type(found.value))
      throw new Error(
        "WRONGTYPE Operation against a key holding the wrong kind of value",
      );
    return found?.value as T | undefined;
  }
  const isString = (v: Value) => typeof v === "string";
  const isSet = (v: Value) => v instanceof Set;
  const isMap = (v: Value) => v instanceof Map;
  const string = (key: string) => read<string>(key, isString);
  function collection<T extends Value>(
    key: string,
    type: (v: Value) => boolean,
    create: () => T,
  ) {
    let value = read<T>(key, type);
    if (value === undefined) data.set(key, { value: (value = create()) });
    return value;
  }
  const set = (key: string) => collection(key, isSet, () => new Set<string>());
  const hash = (key: string) =>
    collection(key, isMap, () => new Map<string, string>());
  const zset = (key: string) =>
    collection(key, isMap, () => new Map<string, number>());
  /** 비운 모음은 Redis처럼 키를 없앤다. */
  function prune(key: string) {
    const value = data.get(key)?.value;
    if (value && typeof value !== "string" && !value.size) data.delete(key);
  }
  const ranked = (key: string) =>
    [...(read<Map<string, number>>(key, isMap) ?? [])].sort(
      (a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1),
    );
  const score = (text: string) =>
    /^\+?inf$/i.test(text)
      ? Infinity
      : /^-inf$/i.test(text)
        ? -Infinity
        : Number(text);
  const glob = (pattern: string) =>
    new RegExp(
      "^" +
        pattern
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replaceAll("*", ".*")
          .replaceAll("?", ".") +
        "$",
    );
  const keys = (pattern = "*") =>
    [...data.keys()].filter((k) => entry(k) && glob(pattern).test(k));
  function ttl(key: string, unit: number) {
    const found = entry(key);
    if (!found) return -2;
    return found.expiresAt === undefined
      ? -1
      : Math.ceil((found.expiresAt - now()) / unit);
  }
  function expire(key: string, ms: number) {
    const found = entry(key);
    if (!found) return 0;
    found.expiresAt = now() + ms;
    return 1;
  }
  function setString(key: string, value: string, options: string[]) {
    let expiresAt: number | undefined;
    let nx = false;
    let xx = false;
    let keep = false;
    let get = false;
    for (let i = 0; i < options.length; i++) {
      const option = options[i].toUpperCase();
      if (option === "NX") nx = true;
      else if (option === "XX") xx = true;
      else if (option === "KEEPTTL") keep = true;
      else if (option === "GET") get = true;
      else if (option === "EX" || option === "PX") {
        const amount = Number(options[++i]);
        if (!Number.isInteger(amount) || amount <= 0)
          throw new Error("ERR invalid expire time in 'set' command");
        expiresAt = now() + amount * (option === "EX" ? 1000 : 1);
      } else throw new Error("ERR syntax error");
    }
    const old = entry(key);
    const previous = get ? (string(key) ?? null) : undefined;
    if ((nx && old) || (xx && !old)) return previous ?? null;
    data.set(key, { value, expiresAt: keep ? old?.expiresAt : expiresAt });
    return get ? previous! : "OK";
  }
  function pairs(args: string[]) {
    if (!args.length || args.length % 2)
      throw new Error("ERR wrong number of arguments");
    return Array.from(
      { length: args.length / 2 },
      (_, i) => [args[i * 2], args[i * 2 + 1]] as const,
    );
  }

  function execute(command: Command): Reply {
    const [name, key, ...args] = command;
    const count = (items: string[], act: (item: string) => boolean) =>
      items.filter(act).length;
    switch (name?.toUpperCase()) {
      case "PING":
        return "PONG";
      case "GET":
        return string(key) ?? null;
      case "SET":
        return setString(key, args[0], args.slice(1));
      case "SETNX":
        return setString(key, args[0], ["NX"]) ? 1 : 0;
      case "SETEX":
        return setString(key, args[1], ["EX", args[0]]);
      case "GETDEL": {
        const value = string(key) ?? null;
        data.delete(key);
        return value;
      }
      case "MGET":
        return [key, ...args].map((k) => {
          const value = entry(k)?.value;
          return typeof value === "string" ? value : null;
        });
      case "MSET":
        for (const [k, v] of pairs([key, ...args])) data.set(k, { value: v });
        return "OK";
      case "DEL":
      case "UNLINK":
        return count([key, ...args], (k) => !!entry(k) && data.delete(k));
      case "EXISTS":
        return count([key, ...args], (k) => !!entry(k));
      case "EXPIRE":
        return expire(key, Number(args[0]) * 1000);
      case "PEXPIRE":
        return expire(key, Number(args[0]));
      case "TTL":
        return ttl(key, 1000);
      case "PTTL":
        return ttl(key, 1);
      case "PERSIST": {
        const found = entry(key);
        if (found?.expiresAt === undefined) return 0;
        delete found.expiresAt;
        return 1;
      }
      case "INCR":
      case "DECR":
      case "INCRBY": {
        const step =
          name.toUpperCase() === "INCRBY"
            ? Number(args[0])
            : name.toUpperCase() === "INCR"
              ? 1
              : -1;
        const next = Number(string(key) ?? 0) + step;
        if (!Number.isInteger(next))
          throw new Error("ERR value is not an integer or out of range");
        data.set(key, {
          value: String(next),
          expiresAt: entry(key)?.expiresAt,
        });
        return next;
      }
      case "SADD": {
        const members = set(key);
        return count(args, (m) => !members.has(m) && !!members.add(m));
      }
      case "SREM": {
        const members = read<Set<string>>(key, isSet);
        const removed = count(args, (m) => !!members?.delete(m));
        prune(key);
        return removed;
      }
      case "SMEMBERS":
        return [...(read<Set<string>>(key, isSet) ?? [])];
      case "SISMEMBER":
        return read<Set<string>>(key, isSet)?.has(args[0]) ? 1 : 0;
      case "SCARD":
        return read<Set<string>>(key, isSet)?.size ?? 0;
      case "HSET": {
        const fields = hash(key);
        let added = 0;
        for (const [f, v] of pairs(args)) {
          if (!fields.has(f)) added++;
          fields.set(f, v);
        }
        return added;
      }
      case "HGET":
        return read<Map<string, string>>(key, isMap)?.get(args[0]) ?? null;
      case "HMGET": {
        const fields = read<Map<string, string>>(key, isMap);
        return args.map((f) => fields?.get(f) ?? null);
      }
      case "HGETALL":
        return [...(read<Map<string, string>>(key, isMap) ?? [])].flat();
      case "HKEYS":
        return [...(read<Map<string, string>>(key, isMap)?.keys() ?? [])];
      case "HVALS":
        return [...(read<Map<string, string>>(key, isMap)?.values() ?? [])];
      case "HLEN":
        return read<Map<string, string>>(key, isMap)?.size ?? 0;
      case "HEXISTS":
        return read<Map<string, string>>(key, isMap)?.has(args[0]) ? 1 : 0;
      case "HDEL": {
        const fields = read<Map<string, string>>(key, isMap);
        const removed = count(args, (f) => !!fields?.delete(f));
        prune(key);
        return removed;
      }
      case "ZADD": {
        const nx = args[0]?.toUpperCase() === "NX";
        const members = zset(key);
        let added = 0;
        for (const [s, m] of pairs(nx ? args.slice(1) : args)) {
          if (nx && members.has(m)) continue;
          if (!members.has(m)) added++;
          members.set(m, score(s));
        }
        return added;
      }
      case "ZREM": {
        const members = read<Map<string, number>>(key, isMap);
        const removed = count(args, (m) => !!members?.delete(m));
        prune(key);
        return removed;
      }
      case "ZCARD":
        return read<Map<string, number>>(key, isMap)?.size ?? 0;
      case "ZSCORE": {
        const found = read<Map<string, number>>(key, isMap)?.get(args[0]);
        return found === undefined ? null : String(found);
      }
      case "ZRANGE": {
        const [start, stop, ...flags] = args;
        const options = flags.map((f) => f.toUpperCase());
        if (options.some((f) => f !== "REV" && f !== "WITHSCORES"))
          throw new Error("ERR unsupported ZRANGE option");
        const all = ranked(key);
        if (options.includes("REV")) all.reverse();
        const at = (text: string) =>
          Number(text) < 0 ? all.length + Number(text) : Number(text);
        const slice = all.slice(Math.max(0, at(start)), at(stop) + 1);
        return options.includes("WITHSCORES")
          ? slice.flatMap(([m, s]) => [m, String(s)])
          : slice.map(([m]) => m);
      }
      case "ZRANGEBYSCORE":
      case "ZREMRANGEBYSCORE":
      case "ZCOUNT": {
        const [min, max] = [score(args[0]), score(args[1])];
        const found = ranked(key)
          .filter(([, s]) => s >= min && s <= max)
          .map(([m]) => m);
        if (name.toUpperCase() === "ZCOUNT") return found.length;
        if (name.toUpperCase() === "ZRANGEBYSCORE") return found;
        const members = read<Map<string, number>>(key, isMap);
        for (const m of found) members!.delete(m);
        prune(key);
        return found.length;
      }
      case "KEYS":
        return keys(key);
      case "SCAN": {
        const at = args.findIndex((a) => a.toUpperCase() === "MATCH");
        return ["0", keys(at < 0 ? "*" : args[at + 1])];
      }
      case "EVAL": {
        const script = scripts.find((s) => s.matches(key));
        if (!script) throw new Error("ERR 가짜 Redis가 모르는 스크립트");
        const n = Number(args[0]);
        return script.run(args.slice(1, 1 + n), args.slice(1 + n), (...inner) =>
          execute(inner),
        );
      }
      default:
        throw new Error(`ERR 가짜 Redis가 지원하지 않는 명령 '${name}'`);
    }
  }

  function reply(raw: unknown) {
    if (
      !Array.isArray(raw) ||
      !raw.every((a) => typeof a === "string" || typeof a === "number")
    )
      return { error: "ERR failed to parse command" };
    const command = raw.map(String);
    log.push(command);
    if (failure?.(command)) return { error: "ERR 주입한 실패" };
    try {
      return { result: execute(command) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    largestRequest = Math.max(largestRequest, body.length);
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (down) return send(500, { error: "ERR 주입한 장애" });
    if (req.headers.authorization !== `Bearer ${token}`)
      return send(401, { error: "WRONGPASS invalid token" });
    if (req.method !== "POST") return send(405, { error: "ERR POST만 지원" });
    if (body.length > requestLimit)
      return send(400, { error: "ERR max request size exceeded" });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      return send(400, { error: "ERR failed to parse command" });
    }
    if (req.url === "/pipeline" || req.url === "/multi-exec") {
      if (!Array.isArray(parsed))
        return send(400, { error: "ERR failed to parse pipeline" });
      // 트랜잭션은 명령 하나가 거절되면 아무것도 적용하지 않는다.
      const rejected = (command: unknown) =>
        Array.isArray(command) && failure?.(command.map(String));
      if (req.url === "/multi-exec" && parsed.some(rejected))
        return send(400, { error: "EXECABORT 주입한 실패" });
      // 각 명령은 await 없이 이어 실행하므로 multi-exec 중간에 다른 요청이 끼지 않는다.
      return send(200, parsed.map(reply));
    }
    if (req.url !== "/") return send(404, { error: "ERR unknown path" });
    const result = reply(parsed);
    send("error" in result ? 400 : 200, result);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token,
    log,
    scripts,
    keys,
    command: (...command: Command) => execute(command),
    /** 만료를 시험하도록 서버 시계를 앞으로 돌린다. */
    advance: (ms: number) => void (offset += ms),
    failWhen: (next?: Failure) => void (failure = next),
    setDown: (value: boolean) => void (down = value),
    get largestRequest() {
      return largestRequest;
    },
    reset() {
      data.clear();
      log.length = 0;
      offset = 0;
      failure = undefined;
      down = false;
    },
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
export type FakeRedis = Awaited<ReturnType<typeof fakeRedis>>;
