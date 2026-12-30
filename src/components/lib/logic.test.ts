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
import { budget, schedule } from "@/lib/engine";
import { ApiError, streamTrip } from "@/hooks/api";
import { buildEdges, narrow, wide } from "@/components/dev/graph-layout";
import { describeMode, setupGuide, normalizeConfig } from "./ai-mode";
import { compareItineraries } from "./compare";
import { dateLabel, localIso } from "./format";
import { groupHistory, logsRemoved, savedLabel } from "./history";
import {
  estimatedCost,
  estimateMark,
  officialRows,
  phoneHref,
} from "./place-info";
import { loginUrl, safeNext } from "./login";
import { tripToMarkdown } from "./markdown";
import { editMoney } from "./money";
import { readNdjson } from "./ndjson";
import { dayStartTime, spareLabel, spareTimes } from "./spare-time";
import { restoredReasons, splitQueries } from "./trip-text";
import { validatePreferences } from "./validate";
import {
  displayStatus,
  estimateProgress,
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

test("진행률: 재조정으로 단계가 다시 돌아도 뒤로 가지 않고 100%에 닿지 않는다", () => {
  const plan = [
    "retrievePlaces",
    "rankPlaces",
    "generateItinerary",
    "buildSchedule",
    "calculateBudget",
    "validateItinerary",
  ];
  const visits = [
    ...["parseRequest", ...plan].map((nodeName) => ({ nodeName, round: 0 })),
    ...[1, 2, 3].flatMap((round) =>
      ["reviseItinerary", ...plan].map((nodeName) => ({ nodeName, round })),
    ),
    { nodeName: "finalizeItinerary", round: 3 },
  ];
  let logs: Log[] = [];
  let last = estimateProgress(logs, 100);
  assert.equal(last, 0);
  const next = (seconds: number) => {
    const value = estimateProgress(logs, seconds);
    assert.ok(value >= last && value < 100, `${last} → ${value}`);
    last = value;
  };
  visits.forEach(({ nodeName, round }, i) => {
    const log = {
      nodeExecutionId: String(i),
      nodeName,
      status: "running",
      retryCount: round,
    } as Log;
    logs = upsertLog(logs, log);
    for (const seconds of [0, 1, 10, 60, 600]) next(seconds);
    logs = upsertLog(logs, { ...log, status: "success" });
    next(0);
    // 이 화면이 모르는 단계가 끼어도 그 자리에 머문다.
    const unknown = { ...log, nodeExecutionId: `x${i}`, nodeName: "newNode" };
    assert.equal(estimateProgress([...logs, unknown], 0), last);
  });
});

test("진행률: 초안이 오래 걸리면 계속 차오르되 점점 느려지고 단계 끝에 닿지 않는다", () => {
  const log = {
    nodeExecutionId: "1",
    nodeName: "generateItinerary",
    status: "running",
    retryCount: 0,
  } as Log;
  const at = (seconds: number) => estimateProgress([log], seconds);
  const end = estimateProgress([{ ...log, status: "success" }], 0);
  const steps = [0, 46, 92, 138, 184].map(at);
  const gains = steps.slice(1).map((value, i) => value - steps[i]);
  gains.forEach((gain, i) => {
    assert.ok(gain > 0);
    if (i) assert.ok(gain < gains[i - 1]);
  });
  // 가장 긴 단계라 예상 시간 동안 눈에 띄게 움직인다.
  assert.ok(gains[0] > 30, String(gains[0]));
  assert.ok(at(3600) < end);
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
    embeddingProvider: "mock",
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

// 도착과 출발을 직접 정하는 하루. 이동은 장소마다 10분, 마지막은 20분이다.
const timedDay = (n: number, times: [string, string][], endArrival: string) => {
  const base = day(
    n,
    times.map(([arrival], i) => [`p${i}`, arrival]),
  );
  base.visits.forEach((v, i) => (v.departure = times[i][1]));
  return { ...base, endArrival };
};

test("여유 시간: 앞 출발과 이동 시간을 뺀 나머지만 센다", () => {
  const p = { arrival: "11:00", dayStart: "09:00" };
  // 첫날은 도착 시각 11:00, 다음 날은 하루 시작 09:00부터 잰다.
  assert.equal(dayStartTime({ day: 1 }, p), "11:00");
  assert.equal(dayStartTime({ day: 2 }, p), "09:00");
  assert.equal(dayStartTime({ day: 1 }, { ...p, arrival: "08:00" }), "09:00");
  const times: [string, string][] = [
    ["11:10", "12:00"],
    ["12:10", "13:00"],
    ["15:20", "16:00"],
  ];
  assert.deepEqual(spareTimes(timedDay(1, times, "16:20"), p), {
    visits: [0, 0, 130],
    end: 0,
  });
  assert.deepEqual(spareTimes(timedDay(2, times, "17:00"), p), {
    visits: [120, 0, 130],
    end: 40,
  });
  // 장소가 없는 날은 출발 시각부터 숙소 도착까지, 겹친 시간은 음수가 아닌 0.
  assert.deepEqual(spareTimes(timedDay(2, [], "09:20"), p), {
    visits: [],
    end: 0,
  });
  assert.deepEqual(
    spareTimes(timedDay(2, [["09:00", "10:00"]], "10:20"), p).visits,
    [0],
  );
});

test("여유 시간: 30분부터 표시한다", () => {
  assert.equal(spareLabel(29), "");
  assert.equal(spareLabel(30), "여유 시간 30분");
  assert.equal(spareLabel(130), "여유 시간 2시간 10분");
});

test("여유 시간: 서버가 만든 시간표에서 영업 시작 대기만 잡힌다", () => {
  const near = (id: string, openTime: string) => ({ ...place(id), openTime });
  const places = [near("a", "09:00"), near("b", "15:00")];
  const p = {
    ...defaults,
    startDate: "2027-01-01",
    endDate: "2027-01-02",
    startLocation: "제주국제공항",
    endLocation: "제주국제공항",
  };
  const { itinerary } = schedule(
    p,
    [
      { day: 1, visits: places.map((v) => ({ placeId: v.id, reason: "" })) },
      { day: 2, visits: [{ placeId: "b", reason: "" }] },
    ],
    places,
  );
  const [one, two] = itinerary.map((d) => spareTimes(d, p));
  assert.equal(one.visits[0], 0);
  assert.ok(one.visits[1] > 30);
  assert.ok(two.visits[0] > one.visits[1]);
  assert.deepEqual([one.end, two.end], [0, 0]);
});

test("Markdown: 이동 칸과 마지막 이동에 여유 시간을 적는다", () => {
  const d = timedDay(
    2,
    [
      ["09:10", "10:00"],
      ["12:20", "13:00"],
    ],
    "14:00",
  );
  const text = tripToMarkdown({
    preferences: { ...defaults, dayStart: "09:00" },
    itinerary: [d],
    budgetSummary: budget(defaults, [d]),
    validationErrors: [],
    isValid: true,
  } as unknown as Trip);
  assert.ok(text.includes("| 09:10~10:00 | p0 | 10분 |"));
  assert.ok(text.includes("| 12:20~13:00 | p1 | 10분, 여유 시간 2시간 10분 |"));
  assert.ok(text.includes("(마지막 이동 약 20분, 여유 시간 40분)"));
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
  assert.ok(!real.title.includes("로컬"));
});

test("AI 모드: 로컬 임베딩을 Mock과 구분하고 예전 응답은 OpenAI로 채운다", () => {
  const raw = {
    mock: false,
    mockSearch: false,
    provider: "anthropic",
    debug: true,
    configured: true,
    model: "claude-x",
    embedding: "multilingual-e5-small",
    history: [],
  };
  const local = describeMode(
    normalizeConfig({ ...raw, embeddingProvider: "local" }),
  );
  assert.equal(local.title, "Claude로 일정 생성 · 검색은 로컬 임베딩");
  assert.match(local.detail, /multilingual-e5-small.*외부로 보내지 않고 키도/);
  assert.ok(!(local.title + local.detail).includes("Mock"));
  const source = (patch: object) =>
    normalizeConfig({ ...raw, ...patch }).embeddingProvider;
  assert.equal(source({}), "openai");
  assert.equal(source({ mockSearch: true }), "mock");
  assert.equal(source({ mock: true, embeddingProvider: "local" }), "mock");
});

test("키 안내: provider와 검색 방식에 필요한 키만 말한다", () => {
  const guide = (provider: string, embeddingProvider: string) =>
    setupGuide({ provider, embeddingProvider }) ?? "";
  for (const search of ["mock", "local"]) {
    assert.ok(!guide("anthropic", search).includes("OPENAI"));
    assert.match(guide("openai", search), /일정 생성에 OPENAI_API_KEY/);
  }
  const both = guide("anthropic", "openai");
  assert.match(both, /ANTHROPIC_API_KEY.*OPENAI_API_KEY/);
  assert.match(both, /EMBEDDING_PROVIDER=local.*ENABLE_MOCK_SEARCH=true/);
  assert.match(guide("openai", "openai"), /EMBEDDING_PROVIDER=local/);
  assert.ok(!guide("openai", "openai").includes("ANTHROPIC"));
  // 설정값이 틀렸으면 키가 아니라 그 변수를 고치라고 한다.
  const invalid = setupGuide({
    provider: "unknown",
    embeddingProvider: "unknown",
    invalidSettings: ["LLM_PROVIDER", "EMBEDDING_PROVIDER", "ENABLE_MOCK_MODE"],
  });
  assert.ok(invalid);
  assert.match(
    invalid,
    /LLM_PROVIDER\(anthropic 또는 openai\), EMBEDDING_PROVIDER\(local 또는 openai\), ENABLE_MOCK_MODE\(true 또는 false\)/,
  );
  assert.ok(!invalid.includes("API_KEY"));
  const ready = { provider: "anthropic", embeddingProvider: "local" };
  assert.match(
    setupGuide({ ...ready, invalidSettings: ["PLACE_DATA"] }) ?? "",
    /PLACE_DATA\(sample 또는 tour\)/,
  );
  // 장소 자료가 없으면 키가 아니라 자료를 받으라고 한다.
  assert.equal(
    setupGuide({ ...ready, placeDataError: "자료를 받으세요." }),
    "자료를 받으세요.",
  );
});

test("키 안내: 저장소가 없는 Vercel에서는 .env.local 대신 다시 배포하라고 한다", () => {
  const vercel = { embeddingProvider: "local", storage: "missing" } as const;
  const guide = setupGuide({ ...vercel, provider: "anthropic" }) ?? "";
  assert.match(guide, /ANTHROPIC_API_KEY.*Vercel.*다시 배포/);
  assert.ok(!guide.includes(".env.local"));
  // Mock은 키가 필요 없으므로 저장소 안내만 남는다.
  assert.equal(setupGuide({ ...vercel, provider: "mock" }), null);
});

test("입력 중인 잘못된 날짜에도 표시 함수가 예외를 내지 않는다", () => {
  // 날짜 칸에 숫자를 이어 치면 브라우저가 6자리 연도를 넘길 수 있다.
  for (const value of ["", "202701-01-09", "2027-13-40"])
    assert.equal(dateLabel(value), "날짜 미정");
  assert.match(dateLabel("2027-01-15"), /1월 15일/);
});

test("되돌린 변경: 응답과 검증 오류의 겹치는 사유를 한 번만 보여 준다", () => {
  assert.deepEqual(
    restoredReasons({
      finalResponse:
        "2회 재조정했지만 조건을 모두 만족하지 못했습니다.\n- 예산 초과 5000원\n예산을 올려 주세요.\n이번 변경은 적용하지 않고 이전 일정을 유지했습니다.",
      validationErrors: ["예산 초과 5000원", "숙소 누락"],
    }),
    [
      "2회 재조정했지만 조건을 모두 만족하지 못했습니다.",
      "예산 초과 5000원",
      "예산을 올려 주세요.",
      "숙소 누락",
    ],
  );
});

test("검색어: 합쳐진 query를 나누고 중복을 뺀다", () => {
  assert.deepEqual(splitQueries("제주 맛집 | 실내 전시 | 제주 맛집"), [
    "제주 맛집",
    "실내 전시",
  ]);
  assert.deepEqual(splitQueries(""), []);
});

test("금액 입력: 중간을 고쳐도 커서가 같은 숫자 옆에 남는다", () => {
  // 800,000의 8 뒤에 1을 넣은 직후
  assert.deepEqual(editMoney("8100,000", 2), {
    value: 8100000,
    text: "8,100,000",
    caret: 3,
  });
  // 1,234,567에서 2를 지운 직후
  assert.deepEqual(editMoney("1,34,567", 2), {
    value: 134567,
    text: "134,567",
    caret: 1,
  });
  assert.deepEqual(editMoney("0", 1), { value: 0, text: "", caret: 0 });
  assert.deepEqual(editMoney("5", 1), { value: 5, text: "5", caret: 1 });
  assert.equal(editMoney("12345678901", 11).value, 1234567890);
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

test("지난 일정: 여행마다 묶고 최신 시각과 처음 제목을 쓴다", () => {
  const item = (
    runId: string,
    threadId: string,
    title: string,
    day: string,
  ) => ({
    runId,
    threadId,
    title,
    savedAt: `2027-01-${day}T03:00:00Z`,
  });
  const trips = groupHistory([
    item("r4", "a", "삭제: 카페", "04"),
    item("r3", "b", "가족 여행", "03"),
    item("r2", "a", "고정: 바다", "02"),
    item("r1", "a", "바다 여행", "01"),
  ]);
  assert.deepEqual(
    trips.map((t) => [t.threadId, t.title, t.edits, t.savedAt?.slice(8, 10)]),
    [
      ["a", "바다 여행", 2, "04"],
      ["b", "가족 여행", 0, "03"],
    ],
  );
});

test("저장 시각: 없거나 틀리면 비우고 다른 해면 연도를 붙인다", () => {
  const now = new Date(2027, 0, 9);
  const at = (y: number) => new Date(y, 0, 5, 15, 7).toISOString();
  assert.equal(savedLabel(undefined, now), "");
  assert.equal(savedLabel("어제", now), "");
  assert.match(savedLabel(at(2027), now), /^1월 5일.*3:07 저장$/);
  assert.match(savedLabel(at(2026), now), /^2026년 1월 5일/);
});

test("장소 자료: 추정 표시, 원문의 줄바꿈, 휴무 요일, 전화 링크", () => {
  const bare = place("a");
  assert.equal(estimateMark(bare, "price"), "");
  assert.deepEqual(officialRows(bare), []);
  const real: Place = {
    ...bare,
    estimated: ["hours"],
    closedWeekdays: [1, 2],
    officialInfo: { hours: "09:00<br />18:00 <b>입장</b>" },
    phone: "064-123-4567",
    checkedAt: "2027-01-01",
  };
  assert.equal(estimateMark(real, "hours"), " (추정)");
  assert.equal(estimateMark(real, "price"), "");
  // <br>만 줄바꿈이 되고 다른 태그는 글자로 남는다.
  assert.deepEqual(
    officialRows(real).map((r) => r.value),
    [
      "09:00\n18:00 <b>입장</b>",
      "월요일, 화요일",
      "064-123-4567",
      "2027-01-01",
    ],
  );
  assert.equal(phoneHref("064-123-4567"), "tel:0641234567");
  assert.equal(phoneHref("관리소 064-123-4567, 064-1"), undefined);
});

test("추정 금액: 총액에 들어간 장소와 숙소만 더하고 Markdown에 알린다", () => {
  const itinerary = [
    day(1, [
      ["a", "10:00"],
      ["b", "11:00"],
    ]),
  ];
  const guess = (p: Place): Place => ({
    ...p,
    isSample: false,
    estimated: ["price", "hours"],
    source: "공식 <자료>",
  });
  itinerary[0].visits[0].place = guess(place("a"));
  itinerary[0].visits[1].place = { ...place("b"), isSample: false };
  const hotel = {
    ...guess(place("h")),
    category: "hotel" as const,
    pricingType: "PER_ROOM_PER_NIGHT" as const,
    basePrice: 90000,
    capacity: 2,
  };
  const base = { ...defaults, startDate: "2027-01-01", endDate: "2027-01-02" };
  const tripOf = (patch: object) => {
    const preferences = { ...base, ...patch };
    return {
      preferences,
      itinerary,
      hotel,
      budgetSummary: budget(preferences, itinerary, hotel),
      validationErrors: [],
      isValid: true,
    } as unknown as Trip;
  };
  const trip = tripOf({ includeHotel: true });
  assert.deepEqual(estimatedCost(trip), {
    count: 2,
    amount: 14000 + trip.budgetSummary.accommodation,
  });
  assert.ok(trip.budgetSummary.accommodation > 0);
  for (const patch of [{ includeHotel: false }, { hotelBooked: true }])
    assert.deepEqual(estimatedCost(tripOf(patch)), { count: 1, amount: 14000 });
  const text = tripToMarkdown(trip);
  assert.ok(text.includes("| 14,000원 (추정) |"));
  assert.ok(text.includes("| 14,000원 |"));
  assert.ok(text.includes("추정한 금액이 섞여 있습니다. (장소 2곳"));
  assert.ok(text.includes("- a: 운영 09:00~20:00 (추정), 출처 공식 &lt;자료>"));
  assert.ok(!text.includes("샘플"));
});

test("지워진 로그: 이전 서버 응답과 불러온 로그를 구분한다", () => {
  assert.equal(logsRemoved({ hasLogs: false }), true);
  assert.equal(logsRemoved({ hasLogs: true }), false);
  // 필드가 없는 서버의 실행은 지워졌다고 단정하지 않는다.
  assert.equal(logsRemoved({}), false);
  // 목록을 받은 뒤 지워졌거나, 지워지기 전에 이미 불러온 경우
  assert.equal(logsRemoved({ hasLogs: true }, []), true);
  assert.equal(logsRemoved({ hasLogs: false }, [{}]), false);
});

test("로그인 후 이동: 같은 사이트의 화면 경로만 따른다", () => {
  assert.equal(safeNext("/developer?tab=rag#top"), "/developer?tab=rag#top");
  for (const bad of [
    null,
    "",
    "developer",
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/.//evil.example",
    "/x/..//evil.example",
    "javascript:alert(1)",
    "/login?next=/login",
    "/api/config",
  ])
    assert.equal(safeNext(bad), "/", String(bad));
  assert.equal(loginUrl("/"), "/login");
  assert.equal(safeNext("/loginhelp"), "/loginhelp");
});
