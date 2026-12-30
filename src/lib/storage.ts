import { createHash } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  categories,
  preferences,
  type Budget,
  type Day,
  type Log,
  type Place,
  type SearchResult,
  type Trip,
} from "@/types";
import { PublicError } from "@/lib/ai/models";
import type { Committed, Constraints } from "@/lib/graph/state";

// 저장 파일은 사람이 고치거나 깨질 수 있으므로 신뢰하지 않고 검증한다.
// 모르는 필드는 버리지 않는다. 버리면 새로 생긴 그래프 상태가 재시작 때 조용히 사라진다.
const amount = z.number();
// 자정을 넘긴 일정은 24시보다 큰 시각을 갖는다.
const time = z.string().regex(/^\d{2,3}:\d{2}$/);
const category = z.enum(categories);
const place: z.ZodType<Place> = z.looseObject({
  id: z.string().min(1),
  name: z.string().min(1),
  category,
  region: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  address: z.string(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  adultPrice: amount,
  childPrice: amount,
  durationMinutes: amount,
  openTime: time,
  closeTime: time,
  indoor: z.boolean(),
  parking: z.boolean(),
  rainAvailable: z.boolean(),
  source: z.string(),
  isSample: z.boolean(),
  pricingType: z.enum([
    "PER_PERSON",
    "PER_GROUP",
    "PER_ROOM_PER_NIGHT",
    "PER_VEHICLE_PER_DAY",
    "FREE",
  ]),
  basePrice: amount,
  capacity: amount,
  estimated: z
    .array(z.enum(["price", "hours", "duration", "conditions"]))
    .optional(),
  closedWeekdays: z.array(z.number().int().min(0).max(6)).optional(),
  officialInfo: z
    .looseObject({
      hours: z.string().optional(),
      price: z.string().optional(),
      closed: z.string().optional(),
    })
    .optional(),
  phone: z.string().optional(),
  checkedAt: z.string().optional(),
});
const hits = z.array(
  z.looseObject({ place, text: z.string(), similarity: amount, score: amount }),
);
const search: z.ZodType<SearchResult> = z.looseObject({
  query: z.string(),
  queries: z.array(z.string()),
  raw: hits,
  hits,
  cacheHits: amount,
  embedded: amount,
  model: z.string(),
});
const itinerary: z.ZodType<Day[]> = z.array(
  z.looseObject({
    day: z.number().int().min(1),
    date: z.iso.date(),
    visits: z.array(
      z.looseObject({
        place,
        reason: z.string(),
        arrival: time,
        departure: time,
        travelMinutes: amount,
        cost: amount,
      }),
    ),
    endArrival: time,
    endTravelMinutes: amount,
  }),
);
const budget: z.ZodType<Budget> = z.looseObject({
  accommodation: amount,
  food: amount,
  cafe: amount,
  attraction: amount,
  activity: amount,
  transportation: amount,
  etc: amount,
  total: amount,
  remaining: amount,
  paid: amount,
  outstanding: amount,
  gross: amount,
});
const constraints: z.ZodType<Constraints> = z.looseObject({
  indoorDays: z.array(z.number().int()),
  rainDays: z.array(z.number().int()),
  lowCost: z.boolean(),
  maxVisitsPerDay: amount.nullable(),
  excluded: z.array(z.string()),
  avoidCategories: z.array(category),
  wanted: z.array(
    z.looseObject({
      category,
      day: z.number().int().nullable(),
      count: amount,
      keyword: z.string().nullable(),
    }),
  ),
});
const committed: z.ZodType<Committed> = z.looseObject({
  preferences,
  constraints,
  locks: z.array(z.string()),
  search,
  context: z.array(place),
  itinerary,
  hotel: place.nullable(),
  budget,
  isValid: z.boolean(),
});
const log: z.ZodType<Log> = z.looseObject({
  runId: z.string(),
  nodeExecutionId: z.string(),
  nodeName: z.string(),
  status: z.enum(["running", "success", "warning", "error"]),
  startedAt: z.string(),
  durationMs: amount.optional(),
  retryCount: amount,
  nextNode: z.string().optional(),
  branchReason: z.string().optional(),
  tokenUsage: z
    .looseObject({ input: amount, output: amount, total: amount })
    .optional(),
  tools: z.array(z.unknown()).optional(),
  message: z.string().optional(),
});
const trip: z.ZodType<Trip> = z.looseObject({
  threadId: z.uuid(),
  runId: z.uuid(),
  preferences,
  userRequest: z.string(),
  search,
  context: z.array(place),
  itinerary,
  previousItinerary: itinerary,
  lockedPlaceIds: z.array(z.string()),
  hotel: place.optional(),
  budgetSummary: budget,
  previousBudget: budget.optional(),
  validationErrors: z.array(z.string()),
  isValid: z.boolean(),
  restored: z.boolean(),
  retryCount: amount,
  executionLogs: z.array(log),
  finalResponse: z.string(),
});
const savedTrip = z.object({
  /** 형식을 바꾸면 올린다. 다른 버전의 파일은 읽지 않고 그대로 둔다. */
  version: z.literal(1),
  threadId: z.uuid(),
  /** 다음 변경이 출발할 그래프 상태 */
  committed,
  /** 오래된 순서의 실행 결과. 마지막이 현재 화면의 일정이다. */
  runs: z.array(z.object({ savedAt: z.iso.datetime(), trip })).min(1),
});
export type SavedTrip = z.infer<typeof savedTrip>;

/** 응답과 파일에 API 키가 남지 않도록 지우고 JSON으로 바꾼다. */
export function safeJson(value: unknown) {
  const keys = [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "TOUR_API_KEY",
    "KV_REST_API_TOKEN",
    "UPSTASH_REDIS_REST_TOKEN",
    "LOGIN_USERS",
    "LOGIN_SECRET",
  ]
    .map((name) => process.env[name]?.trim())
    .filter((key): key is string => !!key);
  const json = JSON.stringify(value, (k, v) =>
    /authorization|api[_-]?key|cookie|secret/i.test(k)
      ? undefined
      : typeof v === "string"
        ? keys.reduce<string>((text, key) => text.replaceAll(key, "[숨김]"), v)
        : v,
  );
  return json.replace(/sk-[a-zA-Z0-9_-]{15,}/g, "[숨김]");
}

// 쿠키 값과 요청의 ID는 해시로만 이름에 쓴다. 값이 드러나지 않고 다른 폴더를 가리킬 수도 없다.
export const hash = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);
/** 저장할 JSON. 다시 읽지 못할 내용이면 오류를 던져 정상 일정을 덮어쓰지 않게 한다. */
export function encodeTrip(saved: SavedTrip) {
  const text = safeJson(saved);
  savedTrip.parse(JSON.parse(text));
  return text;
}
/** 형식이 틀리거나 이름(일정 ID의 해시)이 다르면 오류를 던진다. */
export function decodeTrip(text: string, name: string): SavedTrip {
  const saved = savedTrip.parse(JSON.parse(text));
  if (hash(saved.threadId) !== name) throw new Error("이름과 일정 ID가 다름");
  return saved;
}
function sessionFolder(sessionId: string) {
  const root =
    process.env.TRIP_DATA_DIR?.trim() || path.join(process.cwd(), ".data");
  return path.join(root, "trips", hash(sessionId));
}
const tripFile = (sessionId: string, threadId: string) =>
  path.join(sessionFolder(sessionId), hash(threadId) + ".json");
/** 내부 경로를 뺀, 저장 폴더 안에서의 위치 */
const label = (file: string) => file.split(path.sep).slice(-3).join("/");

/** 저장된 일정이 있는 세션인지. 확인할 수 없으면 없다고 하지 않고 오류를 던진다. */
export function hasSavedTrips(sessionId: string) {
  try {
    return !!statSync(sessionFolder(sessionId), { throwIfNoEntry: false });
  } catch {
    throw new PublicError(
      "일정을 저장한 폴더를 읽지 못했습니다. 폴더 권한을 확인한 뒤 새로고침하세요.",
    );
  }
}
function parse(file: string): SavedTrip | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new PublicError(
      `저장된 일정 파일을 읽지 못했습니다. 파일은 지우지 않았습니다: ${label(file)}`,
    );
  }
  try {
    return decodeTrip(text, path.basename(file, ".json"));
  } catch {
    throw new PublicError(
      `저장된 일정 파일을 읽지 못했습니다. 내용이 깨졌거나 지원하지 않는 형식입니다. 파일은 지우지 않았습니다: ${label(file)}`,
    );
  }
}
/** 없으면 null, 파일이 깨졌으면 PublicError를 던진다. */
export function readTrip(sessionId: string, threadId: string) {
  return parse(tripFile(sessionId, threadId));
}
/** 세션의 모든 일정. 깨진 파일은 건너뛰고 이유를 warnings에 담는다. */
export function readTrips(sessionId: string) {
  const trips: SavedTrip[] = [];
  const warnings: string[] = [];
  if (!hasSavedTrips(sessionId)) return { trips, warnings };
  const folder = sessionFolder(sessionId);
  for (const name of readdirSync(folder)) {
    if (!name.endsWith(".json")) continue;
    try {
      const saved = parse(path.join(folder, name));
      if (saved) trips.push(saved);
    } catch (error) {
      warnings.push((error as Error).message);
    }
  }
  return { trips, warnings };
}
/** Windows에서는 백신 등이 파일을 잠깐 잡고 있으면 이름 바꾸기가 실패하므로 짧게 다시 시도한다. */
function replaceFile(from: string, to: string) {
  for (let attempt = 1; ; attempt++)
    try {
      return renameSync(from, to);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (attempt === 3 || !/^(EPERM|EACCES|EBUSY)$/.test(code ?? ""))
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
}
/**
 * 임시 파일에 모두 쓴 뒤 이름을 바꾸므로, 도중에 꺼져도 이전 파일이 온전히 남는다.
 * 동기 함수라 한 프로세스에서 같은 파일을 동시에 쓰는 일이 없다.
 */
export function writeTrip(sessionId: string, saved: SavedTrip) {
  const file = tripFile(sessionId, saved.threadId);
  const temporary = file + ".tmp";
  try {
    const text = encodeTrip(saved);
    mkdirSync(path.dirname(file), { recursive: true });
    const target = openSync(temporary, "w", 0o600);
    try {
      writeFileSync(target, text);
      fsyncSync(target);
    } finally {
      closeSync(target);
    }
    replaceFile(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // 남은 임시 파일은 읽지 않으며, 다음 저장 때 덮어쓴다.
    }
    const { code } = error as NodeJS.ErrnoException;
    const reason =
      code === "ENOSPC"
        ? "디스크 공간이 부족합니다."
        : code
          ? "저장 폴더에 쓸 수 없습니다."
          : "저장 형식에 맞지 않는 값이 있습니다.";
    throw new PublicError(
      `일정을 파일에 저장하지 못했습니다. ${reason} 지금은 볼 수 있지만 서버를 끄면 사라집니다. 문제를 해결한 뒤 새로고침하면 다시 저장합니다.`,
    );
  }
}
/** 지울 파일이 없으면 false */
export function deleteTrip(sessionId: string, threadId: string) {
  const file = tripFile(sessionId, threadId);
  try {
    if (!statSync(file, { throwIfNoEntry: false })) return false;
    // 본 파일을 먼저 지우면 임시 파일에서 실패했을 때 다시 지울 수 없다.
    rmSync(file + ".tmp", { force: true });
    rmSync(file);
    return true;
  } catch {
    throw new PublicError(
      "일정 파일을 지우지 못했습니다. 잠시 후 다시 시도하세요.",
    );
  }
}

/** 로그와 검색 원본까지 남기는 최근 실행 수 */
const detailedRuns = 3;
/** 오래된 실행은 일정과 비용만 남기고 로그와 검색 원본을 줄인다. */
function slim(trip: Trip): Trip {
  const used = new Set([
    ...trip.itinerary.flatMap((d) => d.visits.map((v) => v.place.id)),
    ...(trip.hotel ? [trip.hotel.id] : []),
  ]);
  return {
    ...trip,
    executionLogs: [],
    context: trip.context.filter((p) => used.has(p.id)),
    search: {
      ...trip.search,
      raw: [],
      hits: trip.search.hits.filter((h) => used.has(h.place.id)),
    },
  };
}
/** 실행 결과를 일정의 마지막 기록으로 더한다. */
export function addRun(
  before: SavedTrip | null,
  trip: Trip,
  committed: Committed,
): SavedTrip {
  const savedAt = new Date().toISOString();
  const runs = [...(before?.runs ?? []), { savedAt, trip }];
  return {
    version: 1,
    threadId: trip.threadId,
    committed,
    runs: runs.map((run, i) =>
      i < runs.length - detailedRuns ? { ...run, trip: slim(run.trip) } : run,
    ),
  };
}
