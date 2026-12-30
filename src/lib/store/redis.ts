import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";
import { PublicError } from "@/lib/ai/models";
import { isLoginSpace } from "@/lib/login";
import { decodeTrip, encodeTrip, hash, type SavedTrip } from "@/lib/storage";
import { command, pipeline, transaction } from "./redis-client";
import {
  maxRuns,
  newestFirst,
  summaries,
  type RunSummary,
  type TripStore,
} from "./types";

// 키 이름에는 파일 방식처럼 쿠키와 일정 ID의 해시만 쓴다.
//   trip:<세션>:<일정>  일정 전체. gzip 후 base64로 줄여 저장 용량과 전송량을 아낀다.
//   trips:<세션>        목록. 일정마다 실행 요약만 담은 해시라 명령 하나로 읽는다.
//   lock:<세션>, slot:<번호>  실행 중 표시
const prefix = "tripmate:v1:";
/** 함수가 강제로 멈춰도 저절로 풀리는 시간. 함수의 최대 실행 시간(300초)보다 길어야 한다. */
const lockSeconds = 310;
/** 그사이 잠금이 만료되어 다른 서버가 잡았다면 지우지 않는다. */
const releaseScript =
  'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0';
const rows = z
  .array(
    z.object({
      runId: z.string(),
      threadId: z.string(),
      title: z.string(),
      savedAt: z.iso.datetime(),
      hasLogs: z.boolean(),
    }),
  )
  .min(1);
type Unsaved = {
  saved: SavedTrip;
  /** 이 결과를 만들 때 저장소에 있던 마지막 실행. 새 일정이면 null */
  base: string | null;
  warning: string;
};
// 저장하지 못한 결과만 이 서버의 메모리에 둔다. 다른 서버에서는 보이지 않는다.
const shared = globalThis as typeof globalThis & {
  tripUnsaved?: Map<string, Map<string, Unsaved>>;
};
const unsavedTrips = (shared.tripUnsaved ??= new Map());

async function release(keys: string[], owner: string) {
  try {
    await pipeline(
      keys.map((key) => ["EVAL", releaseScript, 1, key, owner]),
      { retry: true },
    );
  } catch (e) {
    console.warn(
      `실행 잠금을 풀지 못했습니다. ${lockSeconds}초 안에 저절로 풀립니다. ${(e as Error).message}`,
    );
  }
}
async function acquire(key: string, owner: string) {
  try {
    const result = await command(["SET", key, owner, "NX", "EX", lockSeconds]);
    return result === "OK";
  } catch (e) {
    // 응답만 잃고 잠금은 잡혔을 수 있다.
    await release([key], owner);
    throw e;
  }
}

export function openRedisStore(
  id: string,
  fresh: boolean,
): TripStore | undefined {
  if (!z.uuid().safeParse(id).success && !isLoginSpace(id)) return undefined;
  const session = hash(id);
  const listKey = `${prefix}trips:${session}`;
  const lockKey = `${prefix}lock:${session}`;
  const tripKey = (threadId: string) =>
    `${prefix}trip:${session}:${hash(threadId)}`;
  const waiting = () => unsavedTrips.get(session);
  function forget(threadId: string) {
    const trips = waiting();
    const found = !!trips?.delete(threadId);
    if (!trips?.size) unsavedTrips.delete(session);
    return found;
  }
  async function write(saved: SavedTrip) {
    let text: string;
    try {
      text = encodeTrip(saved);
    } catch {
      throw new PublicError("저장 형식에 맞지 않는 값이 있습니다.");
    }
    await transaction(
      [
        ["SET", tripKey(saved.threadId), gzipSync(text).toString("base64")],
        [
          "HSET",
          listKey,
          hash(saved.threadId),
          JSON.stringify(summaries(JSON.parse(text) as SavedTrip)),
        ],
      ],
      { retry: true },
    );
  }
  /** 다른 서버가 먼저 바꾸거나 지웠으면(또는 실제로는 저장됐으면) 메모리의 결과는 더 이상 최신이 아니다. */
  async function outdated({ saved, base }: Unsaved) {
    const row = await command(["HGET", listKey, hash(saved.threadId)], {
      retry: true,
    });
    const latest =
      typeof row === "string"
        ? rows.parse(JSON.parse(row)).at(-1)!.runId
        : null;
    return latest !== base;
  }
  /** 저장하지 못한 결과를 다시 저장한다. 더 새로운 일정은 덮어쓰지 않는다. */
  async function saveWaiting() {
    if (!waiting()) return;
    const owner = crypto.randomUUID();
    try {
      if (!(await acquire(lockKey, owner))) return;
      try {
        for (const [threadId, trip] of [...(waiting() ?? [])]) {
          if (!(await outdated(trip))) await write(trip.saved);
          forget(threadId);
        }
      } finally {
        await release([lockKey], owner);
      }
    } catch {
      // 남은 일정은 warning으로 계속 알리고 다음에 다시 시도한다.
    }
  }
  function parseList(value: unknown) {
    const runs = new Map<string, RunSummary[]>();
    const warnings: string[] = [];
    // HGETALL의 REST 응답은 [필드, 값, 필드, 값, ...]이다.
    const flat = Array.isArray(value) ? (value as unknown[]) : [];
    for (let i = 0; i < flat.length; i += 2)
      try {
        const list = rows.parse(JSON.parse(String(flat[i + 1])));
        runs.set(list[0].threadId, list);
      } catch {
        warnings.push(
          `저장된 일정 목록의 한 항목을 읽지 못했습니다. 일정은 지우지 않았습니다: ${String(flat[i]).slice(0, 8)}`,
        );
      }
    for (const [threadId, { saved }] of waiting() ?? [])
      runs.set(threadId, summaries(saved));
    return { history: newestFirst([...runs.values()].flat()), warnings };
  }
  return {
    async overview() {
      if (fresh) return { busy: false, storageWarnings: [], history: [] };
      await saveWaiting();
      const [list, locked] = await pipeline(
        [
          ["HGETALL", listKey],
          ["EXISTS", lockKey],
        ],
        { retry: true },
      );
      const { history, warnings } = parseList(list);
      return {
        busy: locked === 1,
        storageWarnings: [
          ...warnings,
          ...new Set([...(waiting()?.values() ?? [])].map((v) => v.warning)),
        ],
        history,
      };
    },
    async find(threadId) {
      const kept = waiting()?.get(threadId);
      if (kept) {
        // 저장소를 확인하지 못하면 이 서버가 가진 결과를 보여 준다.
        if (!(await outdated(kept).catch(() => false))) return kept.saved;
        forget(threadId);
      }
      const value = await command(["GET", tripKey(threadId)], { retry: true });
      if (value === null) return null;
      try {
        const text = gunzipSync(Buffer.from(String(value), "base64"));
        return decodeTrip(text.toString("utf8"), hash(threadId));
      } catch {
        throw new PublicError(
          `저장된 일정을 읽지 못했습니다. 내용이 깨졌거나 지원하지 않는 형식입니다. 일정은 지우지 않았습니다: ${hash(threadId).slice(0, 8)}`,
        );
      }
    },
    async threadOf(runId) {
      const list = await command(["HGETALL", listKey], { retry: true });
      return parseList(list).history.find((run) => run.runId === runId)
        ?.threadId;
    },
    warning: (threadId) => waiting()?.get(threadId)?.warning,
    async save(saved) {
      const { threadId, runs } = saved;
      const base =
        waiting()?.get(threadId)?.base ??
        (waiting()?.has(threadId) ? null : (runs.at(-2)?.trip.runId ?? null));
      try {
        await write(saved);
        forget(threadId);
      } catch (e) {
        const trips = waiting() ?? new Map<string, Unsaved>();
        trips.set(threadId, {
          saved,
          base,
          warning: `일정을 저장하지 못했습니다. ${(e as Error).message} 이 결과는 요청을 처리한 서버의 메모리에만 있어, 새로고침하거나 다른 서버로 연결되면 보이지 않을 수 있습니다. 필요한 내용은 지금 따로 적어 두세요.`,
        });
        unsavedTrips.set(session, trips);
      }
    },
    async remove(threadId) {
      const counts = await transaction([
        ["DEL", tripKey(threadId)],
        ["HDEL", listKey, hash(threadId)],
      ]);
      const kept = forget(threadId);
      return kept || counts.some((count) => count === 1);
    },
    async lock(kind) {
      const owner = crypto.randomUUID();
      if (!(await acquire(lockKey, owner))) return "busy";
      const held = [lockKey];
      const lock = { release: () => release(held, owner) };
      if (kind === "edit") return lock;
      try {
        for (let i = 0; i < maxRuns; i++) {
          const slot = `${prefix}slot:${i}`;
          if (await acquire(slot, owner)) {
            held.push(slot);
            return lock;
          }
        }
      } catch (e) {
        await lock.release();
        throw e;
      }
      await lock.release();
      return "full";
    },
  };
}
