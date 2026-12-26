import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  defaults,
  nodes,
  type Day,
  type Log,
  type Place,
  type Trip,
} from "@/types";
import { budget } from "@/lib/engine";
import { ApiError, streamTrip } from "@/hooks/api";
import { buildEdges, narrow, wide } from "@/components/dev/graph-layout";
import { describeMode, missingKeyGuide, normalizeConfig } from "./ai-mode";
import { compareItineraries } from "./compare";
import { dateLabel, localIso } from "./format";
import { tripToMarkdown } from "./markdown";
import { readNdjson } from "./ndjson";
import { validatePreferences } from "./validate";
import {
  displayStatus,
  llmPlanned,
  nodeLabel,
  readStateDiff,
  roundLabel,
  summarizeNodes,
  upsertLog,
  withSession,
} from "./workflow";

const place = (id: string, name = id): Place => ({
  id,
  name,
  category: "cafe",
  region: "애월",
  description: "",
  tags: [],
  address: "",
  latitude: 33.4,
  longitude: 126.3,
  adultPrice: 7000,
  childPrice: 5000,
  durationMinutes: 60,
  openTime: "09:00",
  closeTime: "20:00",
  indoor: true,
  parking: true,
  rainAvailable: true,
  source: "test",
  isSample: true,
  pricingType: "PER_PERSON",
  basePrice: 0,
  capacity: 1,
});
const day = (n: number, visits: [string, string][]): Day => ({
  day: n,
  date: `2027-01-0${n}`,
  endArrival: "18:00",
  endTravelMinutes: 20,
  visits: visits.map(([id, arrival]) => ({
    place: place(id),
    arrival,
    departure: "12:00",
    travelMinutes: 10,
    cost: 14000,
    reason: "좋은 | 카페",
  })),
});
const log = (patch: Partial<Log>): Log => ({
  runId: "r",
  nodeExecutionId: "1",
  nodeName: "parseRequest",
  status: "running",
  startedAt: "2027-01-01T00:00:00Z",
  retryCount: 0,
  ...patch,
});
const preferences = {
  ...defaults,
  startDate: "2027-01-01",
  endDate: "2027-01-02",
};

test("NDJSON: 한글 바이트 중간에서 잘려도 모든 줄을 복원한다", async () => {
  const bytes = new TextEncoder().encode('{"a":"제주"}\n{"a":"바다"}');
  const events: unknown[] = [];
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const b of bytes) c.enqueue(new Uint8Array([b]));
      c.close();
    },
  });
  await readNdjson(body, (e) => events.push(e));
  assert.deepEqual(events, [{ a: "제주" }, { a: "바다" }]);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (text: string, status = 200) => {
  globalThis.fetch = async () => new Response(text, { status });
};

test("스트림: result 없이 끝나거나 깨지면 성공으로 처리하지 않는다", async () => {
  const logs: Log[] = [];
  reply(JSON.stringify({ type: "log", log: log({}) }) + "\n");
  await assert.rejects(
    streamTrip("chat", {}, (l) => logs.push(l)),
    /결과를 받기 전에/,
  );
  assert.equal(logs.length, 1);
  reply('{"type":"log"');
  await assert.rejects(
    streamTrip("chat", {}, () => {}),
    /연결이 끊겨/,
  );
  reply('{"type":"error","error":"서버 오류"}\n');
  await assert.rejects(
    streamTrip("chat", {}, () => {}),
    /서버 오류/,
  );
  reply('{"error":"진행 중인 요청"}', 409);
  await assert.rejects(
    streamTrip("chat", {}, () => {}),
    { status: 409, message: "진행 중인 요청" },
  );
});

test("로그: 같은 실행은 갱신하고 재실행은 따로 센다", () => {
  let logs = upsertLog([], log({ input: { a: 1 } }));
  logs = upsertLog(logs, log({ status: "success", durationMs: 30 }));
  logs = upsertLog(
    logs,
    log({
      nodeExecutionId: "2",
      status: "success",
      durationMs: 20,
      retryCount: 1,
    }),
  );
  assert.equal(logs.length, 2);
  assert.deepEqual(logs[0].input, { a: 1 });
  const state = summarizeNodes(logs).get("parseRequest")!;
  assert.deepEqual(
    [state.executions, state.totalMs, state.retries],
    [2, 50, 1],
  );
});

test("State Diff: 전후 형식과 단순 값 형식을 구분한다", () => {
  assert.deepEqual(readStateDiff({ a: { before: 1, after: 2 }, b: 3 }), [
    { key: "a", paired: true, before: 1, after: 2 },
    { key: "b", paired: false, after: 3 },
  ]);
  assert.deepEqual(readStateDiff(undefined), []);
});

test("그래프: 모든 노드가 배치되고 기록된 이동만 지나간 것으로 표시한다", () => {
  for (const positions of [wide, narrow])
    for (const n of nodes) assert.ok(positions[n], n);
  const edges = buildEdges(
    [
      log({ nextNode: "retrievePlaces" }),
      log({ nextNode: "buildSchedule" }),
      log({ nextNode: "__end__" }),
    ],
    wide,
  );
  const taken = edges.filter((e) => e.taken).map((e) => e.target);
  assert.deepEqual(taken, ["retrievePlaces", "buildSchedule"]);
});

test("비교: 추가, 삭제, 날짜 변경, 시간 변경을 구분한다", () => {
  const before = [
    day(1, [
      ["a", "10:00"],
      ["b", "11:00"],
      ["c", "13:00"],
    ]),
    day(2, [["d", "10:00"]]),
  ];
  const after = [
    day(1, [
      ["a", "10:00"],
      ["b", "11:30"],
      ["e", "14:00"],
    ]),
    day(2, [["c", "10:00"]]),
  ];
  const kinds = Object.fromEntries(
    compareItineraries(before, after).map((c) => [c.place.id, c.kind]),
  );
  assert.deepEqual(kinds, {
    a: "same",
    b: "retimed",
    e: "added",
    c: "moved",
    d: "removed",
  });
});

test("입력 검사: 7일 초과, 뒤집힌 날짜와 시간을 필드별로 알려 준다", () => {
  assert.deepEqual(validatePreferences(preferences), {});
  assert.ok(
    validatePreferences({ ...preferences, endDate: "2027-01-08" }).endDate,
  );
  assert.ok(
    validatePreferences({ ...preferences, endDate: "2026-12-31" }).endDate,
  );
  assert.ok(validatePreferences({ ...preferences, dayEnd: "08:00" }).dayEnd);
  assert.ok(validatePreferences({ ...preferences, interests: [] }).interests);
  assert.ok(validatePreferences({ ...preferences, buffer: 300 }).buffer);
  assert.equal(localIso(1, new Date(2026, 11, 31)), "2027-01-01");
});

test("Markdown: Mock 고지, 표 이스케이프, 제외 항목을 담는다", () => {
  const p = { ...preferences, includeHotel: false };
  const itinerary = [day(1, [["a", "10:00"]])];
  const trip: Trip = {
    threadId: "t",
    runId: "r",
    preferences: p,
    userRequest: "",
    context: [],
    itinerary,
    search: {
      query: "",
      queries: [],
      raw: [],
      hits: [],
      cacheHits: 0,
      embedded: 0,
      model: "Mock",
    },
    previousItinerary: [],
    lockedPlaceIds: [],
    budgetSummary: budget(p, itinerary),
    validationErrors: ["숙소 누락"],
    isValid: false,
    restored: false,
    retryCount: 0,
    executionLogs: [],
    finalResponse: "완성",
  };
  const base = {
    mock: false,
    mockSearch: true,
    provider: "anthropic",
    model: "claude-x",
    embedding: "Mock",
  };
  const text = tripToMarkdown(trip, describeMode({ ...base, mock: true }));
  for (const part of [
    "실제 AI를 사용하지 않고",
    "좋은 \\| 카페",
    "숙박 (총액에서 제외)",
    "- 숙소 누락",
  ])
    assert.ok(text.includes(part), part);
  const mixed = tripToMarkdown(trip, describeMode(base));
  assert.ok(mixed.includes("Claude로 일정 생성 · 검색은 Mock"));
  assert.ok(!mixed.includes("실제 AI를 사용하지 않고"));
});

test("AI 모드: 세 상태를 구분하고 새 필드가 없는 응답도 해석한다", () => {
  const old = {
    mock: false,
    debug: true,
    configured: true,
    model: "m",
    embedding: "e",
    history: [],
  };
  const kind = (patch: object) =>
    describeMode(normalizeConfig({ ...old, ...patch })).kind;
  assert.equal(kind({ mock: true }), "mock");
  assert.equal(kind({}), "real");
  assert.equal(kind({ provider: "anthropic", mockSearch: true }), "mixed");
  assert.equal(kind({ provider: "anthropic", mockSearch: false }), "real");
  assert.deepEqual(
    [
      normalizeConfig(old).provider,
      normalizeConfig(old).mockSearch,
      normalizeConfig({ ...old, mock: true }).mockSearch,
    ],
    ["openai", false, true],
  );
  const real = describeMode(
    normalizeConfig({ ...old, provider: "anthropic", model: "claude-x" }),
  );
  assert.ok(real.title.includes("Claude") && real.detail.includes("claude-x"));
});

test("키 안내: provider와 검색 방식에 필요한 키만 말한다", () => {
  const guide = (provider: string, mockSearch: boolean) =>
    missingKeyGuide({ provider, mockSearch });
  assert.ok(!guide("anthropic", true).includes("OPENAI"));
  assert.match(guide("anthropic", false), /ANTHROPIC_API_KEY.*OPENAI_API_KEY/);
  assert.ok(!guide("openai", false).includes("ANTHROPIC"));
});

test("입력 중인 잘못된 날짜에도 표시 함수가 예외를 내지 않는다", () => {
  // 날짜 칸에 숫자를 이어 치면 브라우저가 6자리 연도를 넘길 수 있다.
  for (const value of ["", "202701-01-09", "2027-13-40"])
    assert.equal(dateLabel(value), "날짜 미정");
  assert.match(dateLabel("2027-01-15"), /1월 15일/);
});

test("끊긴 실행의 running 노드는 수신 중단으로 표시한다", () => {
  assert.equal(displayStatus("running", true), "stopped");
  assert.equal(displayStatus("running", false), "running");
  assert.equal(displayStatus("success", true), "success");
  assert.equal(displayStatus(undefined, true), undefined);
});

test("그래프 종료 노드와 재조정 회차를 읽을 수 있게 적는다", () => {
  assert.equal(nodeLabel("__end__"), "종료");
  assert.equal(roundLabel(0), "");
  assert.equal(roundLabel(2), "재조정 2회차");
});

test("LLM 문구는 실제 LLM이 일정 초안을 만든 로그가 있을 때만 쓴다", () => {
  const usage = { input: 10, output: 5, total: 15 };
  const run = (patch: Partial<Log>, restored = false) =>
    llmPlanned({
      restored,
      executionLogs: [
        log({ nodeName: "generateItinerary", status: "success", ...patch }),
      ],
    });
  assert.equal(run({ tokenUsage: usage }), true);
  // Mock이나 재계획 없는 실행에는 토큰 기록이 없다.
  assert.equal(run({}), false);
  assert.equal(run({ status: "error", tokenUsage: usage }), false);
  assert.equal(run({ nodeName: "parseRequest", tokenUsage: usage }), false);
  // 이전 일정을 복원했다면 context는 이번에 LLM에 보낸 값이 아니다.
  assert.equal(run({ tokenUsage: usage }, true), false);
});

test("401이면 세션을 다시 받고 한 번만 재시도한다", async () => {
  let renewed = 0;
  const renew = async () => void renewed++;
  let calls = 0;
  const once = async () => {
    if (++calls === 1) throw new ApiError("만료", 401);
    return "ok";
  };
  assert.equal(await withSession(once, renew), "ok");
  assert.deepEqual([calls, renewed], [2, 1]);

  calls = 0;
  const always = async () => {
    calls++;
    throw new ApiError("만료", 401);
  };
  await assert.rejects(withSession(always, renew), /만료/);
  assert.equal(calls, 2);

  calls = 0;
  const other = async () => {
    calls++;
    throw new ApiError("오류", 502);
  };
  await assert.rejects(withSession(other, renew), /오류/);
  assert.equal(calls, 1);
});
