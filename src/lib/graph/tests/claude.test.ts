// Claude 경로 테스트. 진짜 ChatAnthropic 클라이언트를 로컬 Messages API 대역에 연결한다.
// 대역은 claude-opus-5-6이 400으로 거부하는 요청 형태를 똑같이 거부한다. 모델 품질은 검증하지 않는다.
import "../../../../tests/temp-data";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { defaults, type Log, type RequestInput, type Trip } from "@/types";
import { GET, POST } from "@/app/api/[...path]/route";
import { runTrip } from "@/lib/graph";
import { emptyPatch, type RequestPatch } from "@/lib/ai/schemas";
import type { ToolRecord } from "@/lib/tools";

type Block = {
  type: string;
  id?: string;
  tool_use_id?: string;
  signature?: string;
  is_error?: boolean;
  content?: unknown;
};
type Body = {
  model: string;
  max_tokens: number;
  system: string;
  messages: { role: string; content: string | Block[] }[];
  tools?: { name: string }[];
  tool_choice?: { type: string };
  output_config?: {
    effort?: string;
    format?: { type: string; schema: { properties: object } };
  };
  thinking?: { type: string };
  temperature?: number;
};
type Reply =
  | { json: unknown; stop?: string }
  | { text: string; stop?: string }
  | { calls: { name: string; input: unknown }[]; stop?: string }
  | { status: number };
const key = "sk-ant-test-only-0123456789abcdefghij";
const planner = "claude-sonnet-5-6";
let server: Server;
let requests: Body[] = [];
let headers: Record<string, unknown>[] = [];
let rejected: string[] = [];
let reply: (body: Body) => Reply;

const blocks = (m: Body["messages"][number]) =>
  typeof m.content === "string" ? [] : m.content;
/** 사고 블록 서명에 도구 목록을 담아, 실제 API처럼 앞부분이 바뀐 대화를 찾아낸다. */
const signature = (b: Body) =>
  JSON.stringify([b.system, b.tools?.map((t) => t.name) ?? []]);
function unsupported(b: Body): string | null {
  if (["any", "tool"].includes(b.tool_choice?.type ?? ""))
    return "forced tool_choice";
  if (b.thinking && b.thinking.type !== "adaptive") return "thinking";
  if (["temperature", "top_p", "top_k"].some((k) => k in b)) return "sampling";
  if (b.messages.at(-1)!.role !== "user") return "prefill";
  if (
    /"(minimum|maximum|pattern|nullable)"/.test(
      JSON.stringify(b.output_config ?? {}),
    )
  )
    return "schema keyword";
  for (const [i, m] of b.messages.entries()) {
    for (const block of blocks(m))
      if (block.type === "thinking" && block.signature !== signature(b))
        return "history edited";
    const calls = blocks(m)
      .filter((c) => c.type === "tool_use")
      .map((c) => c.id);
    const results = blocks(b.messages[i + 1] ?? { role: "", content: [] })
      .filter((c) => c.type === "tool_result")
      .map((c) => c.tool_use_id);
    if (calls.join() !== results.join() && calls.length)
      return "tool_result missing";
  }
  return null;
}
before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      const body: Body = JSON.parse(raw);
      requests.push(body);
      headers.push(req.headers);
      const problem = unsupported(body);
      if (problem) rejected.push(problem);
      const answer = problem ? { status: 400 } : reply(body);
      if ("status" in answer) {
        res.statusCode = answer.status;
        res.end(
          JSON.stringify({
            type: "error",
            error: { type: "api_error", message: "invalid x-api-key: " + key },
          }),
        );
        return;
      }
      const calls = "calls" in answer ? answer.calls : [];
      res.end(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: body.model,
          content: [
            { type: "thinking", thinking: "", signature: signature(body) },
            ...("json" in answer
              ? [{ type: "text", text: JSON.stringify(answer.json) }]
              : "text" in answer
                ? [{ type: "text", text: answer.text }]
                : []),
            ...calls.map((c, i) => ({
              type: "tool_use",
              id: `toolu_${requests.length}_${i}`,
              ...c,
            })),
          ],
          stop_reason: answer.stop ?? (calls.length ? "tool_use" : "end_turn"),
          stop_sequence: null,
          usage: {
            input_tokens: 10,
            cache_read_input_tokens: 20,
            cache_creation_input_tokens: 0,
            output_tokens: 5,
          },
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  for (const name of Object.keys(process.env))
    if (/^(OPENAI|ANTHROPIC)_/.test(name)) delete process.env[name];
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.LLM_PROVIDER = "anthropic";
  process.env.ENABLE_MOCK_MODE = "false";
  process.env.ENABLE_MOCK_SEARCH = "true";
  process.env.ENABLE_DEBUG_MODE = "true";
  process.env.ANTHROPIC_PLANNER_MODEL = planner;
});
after(() => server.close());
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = key;
  requests = [];
  headers = [];
  rejected = [];
});

const wants = (b: Body, field: string) =>
  field in (b.output_config?.format?.schema.properties ?? {});
const isPlan = (b: Body) => wants(b, "days");
const payload = (b: Body) => JSON.parse(b.messages[0].content as string);
const hasResults = (b: Body) =>
  b.messages.some((m) => blocks(m).some((c) => c.type === "tool_result"));
type Candidate = { id: string; category: string; cost: number };
/** 후보에서 규칙적으로 고르는 대역 플래너. expensive면 일부러 비싼 곳을 고른다. */
function plan(b: Body, expensive = false) {
  const { candidates } = payload(b) as { candidates: Candidate[] };
  const pick = (category: string) =>
    candidates
      .filter((c) => c.category === category)
      .sort((x, y) => (x.cost - y.cost) * (expensive ? -1 : 1));
  return {
    hotelId: pick("hotel")[0]?.id ?? null,
    days: [1, 2, 3].map((day) => ({
      day,
      visits: [pick("indoor")[day - 1], pick("restaurant")[day - 1]].map(
        (c) => ({
          placeId: c.id,
          reason: "테스트 이유",
        }),
      ),
    })),
  };
}
function respond(
  patch: Partial<RequestPatch> = {},
  custom: (b: Body) => Reply | null = () => null,
) {
  reply = (b) => {
    const special = custom(b);
    if (special) return special;
    if (wants(b, "budget")) return { json: { ...emptyPatch(), ...patch } };
    if (wants(b, "strategies"))
      return {
        json: {
          strategies: ["cheaper_places", "cheaper_hotel"],
          excludePlaceIds: [],
          query: "무료 산책",
          explanation: "저렴한 곳을 다시 찾습니다.",
        },
      };
    if (isPlan(b)) {
      if (hasResults(b)) return { json: plan(b) };
      const [a, c] = payload(b).candidates as Candidate[];
      return {
        calls: [
          {
            name: "calculateTravelTime",
            input: { fromId: "airport", toId: a.id },
          },
          {
            name: "calculateDistance",
            input: { fromId: a.id, toId: "없는-ID" },
          },
          { name: "calculateDistance", input: { fromId: a.id, toId: c.id } },
        ],
      };
    }
    if (hasResults(b)) return { text: "완료" };
    return {
      calls: [
        {
          name: "searchPlaces",
          input: { query: "실내 명소", category: "indoor" },
        },
        { name: "searchRestaurants", input: { query: "맛집" } },
      ],
    };
  };
}
const threadId = "22222222-2222-4222-8222-222222222222";
const preferences = {
  ...defaults,
  budget: 1000000,
  startDate: "2027-01-15",
  endDate: "2027-01-17",
};
async function run(sessionId: string, input: RequestInput = { preferences }) {
  const logs: Log[] = [];
  const result = await runTrip({
    input,
    sessionId,
    threadId,
    runId: crypto.randomUUID(),
    emit: (log) => logs.push(log),
  }).catch((error: unknown) => ({ error }));
  return { result, logs };
}
function trip(value: Trip | { error: unknown }): Trip {
  assert.ok(!("error" in value), "error" in value ? String(value.error) : "");
  return value;
}

test("조건 분석, 도구 왕복, 일정이 Claude의 제약 안에서 완성된다", async () => {
  respond();
  const { result, logs } = await run("claude-ok");
  const t = trip(result);
  assert.ok(t.isValid, t.finalResponse);
  assert.deepEqual(rejected, []);
  assert.equal(t.search.model, "Mock", "검색만 Mock");

  // 분석 1회 + 검색 2회 + 일정 2회. 비용 산정의 기준이 되는 호출 수다.
  assert.equal(requests.length, 5);
  assert.deepEqual(
    requests.map((b) => b.model),
    ["claude-opus-5-6", planner, planner, planner, planner],
  );
  assert.ok(
    requests.every((b) => b.max_tokens === 16000 && b.output_config?.effort),
  );
  assert.ok(headers.every((h) => h.authorization === "Bearer " + key));

  const followUp = requests[2];
  const results = blocks(followUp.messages.at(-1)!);
  assert.equal(results.length, 2, "도구 결과는 한 메시지에 모은다");
  assert.ok(JSON.stringify(results[0].content).includes("places"));

  const done = (name: string) =>
    logs.find((l) => l.nodeName === name && l.status !== "running")!;
  const actors = (done("retrievePlaces").tools as ToolRecord[]).map(
    (x) => x.actor,
  );
  assert.ok(actors.includes("llm:" + planner) && actors.includes("graph"));
  const checks = done("generateItinerary").tools as ToolRecord[];
  assert.deepEqual(
    checks.map((x) => x.status),
    ["success", "error", "success"],
  );
  assert.deepEqual(done("retrievePlaces").tokenUsage, {
    input: 60,
    output: 10,
    total: 70,
  });
});

test("첫 응답에 도구 호출이 없으면 강제하지 않고 한 번 다시 요청한다", async () => {
  let skipped = false;
  respond({}, (b) => {
    if (skipped || b.output_config?.format) return null;
    skipped = true;
    return { text: "찾아보겠습니다." };
  });
  const { result, logs } = await run("claude-nudge");
  assert.ok(trip(result).isValid);
  assert.deepEqual(rejected, []);
  const log = logs.find((l) => l.nodeName === "retrievePlaces" && l.tools)!;
  assert.ok(
    (log.tools as ToolRecord[]).some((x) => x.actor.startsWith("llm:")),
  );
});

test("도구만 계속 부르면 허용 횟수 뒤에 도구를 막고 답을 받는다", async () => {
  respond({}, (b) =>
    isPlan(b)
      ? b.tool_choice?.type === "none"
        ? { json: plan(b) }
        : {
            calls: [
              {
                name: "calculateDistance",
                input: { fromId: "airport", toId: "airport" },
              },
            ],
          }
      : null,
  );
  assert.ok(trip((await run("claude-rounds")).result).isValid);
  assert.equal(requests.filter(isPlan).length, 4);
  assert.deepEqual(rejected, []);
});

test("예산을 넘으면 Claude의 재조정 방침으로 다시 검색해 해결한다", async () => {
  let plans = 0;
  respond({}, (b) =>
    isPlan(b) && hasResults(b) ? { json: plan(b, plans++ === 0) } : null,
  );
  const { result, logs } = await run("claude-revise");
  const t = trip(result);
  assert.ok(t.isValid, t.finalResponse);
  assert.equal(t.retryCount, 1);
  assert.deepEqual(rejected, []);
  const revise = logs.find(
    (l) => l.nodeName === "reviseItinerary" && l.tokenUsage,
  )!;
  assert.match(revise.message!, /저렴한 곳/);
});

test("채팅 변경은 요청하지 않은 날을 보존한다", async () => {
  respond();
  const a = trip((await run("claude-chat")).result);
  respond(
    { add: [{ category: "cafe", day: 2, count: 1, keyword: null }] },
    (b) => {
      if (!isPlan(b)) return null;
      const { candidates, current } = payload(b);
      const cafe = candidates.find((c: Candidate) => c.category === "cafe");
      current[1].visits.push({ placeId: cafe.id, reason: "카페" });
      return { json: { hotelId: null, days: current.slice(1) } };
    },
  );
  const b = trip(
    (
      await run("claude-chat", {
        threadId,
        action: "chat",
        message: "둘째 날 카페 추가",
      })
    ).result,
  );
  assert.ok(b.isValid, b.finalResponse);
  assert.deepEqual(b.itinerary[0], a.itinerary[0]);
  assert.equal(b.itinerary[1].visits.length, a.itinerary[1].visits.length + 1);
});

test("시각과 맞지 않는 식사 이유는 재조정 없이 빼고 내보낸다", async () => {
  respond({}, (b) => {
    if (!isPlan(b) || !hasResults(b)) return null;
    const draft = plan(b);
    for (const d of draft.days)
      for (const v of d.visits) v.reason = "저녁을 먹기에 좋습니다";
    return { json: draft };
  });
  const t = trip((await run("claude-meal")).result);
  assert.ok(t.isValid, t.finalResponse);
  assert.equal(t.retryCount, 0);
  for (const v of t.itinerary.flatMap((d) => d.visits)) {
    assert.ok(v.arrival < "17:00" && v.reason, v.arrival);
    assert.doesNotMatch(v.reason, /저녁/);
  }
});

test("요청한 소재가 아닌 장소를 고르면 성공으로 확정하지 않는다", async () => {
  respond();
  const a = trip((await run("claude-keyword")).result);
  const kart = (pick: string) => {
    respond(
      { add: [{ category: "activity", day: 2, count: 1, keyword: "카트" }] },
      (b) => {
        if (!isPlan(b)) return null;
        const { current } = payload(b);
        current[1].visits = [
          ...a.itinerary[1].visits.map((v) => ({
            placeId: v.place.id,
            reason: "유지",
          })),
          { placeId: pick, reason: "체험" },
        ];
        return { json: { hotelId: null, days: current } };
      },
    );
    return run("claude-keyword", {
      threadId,
      action: "chat",
      message: "둘째 날 카트 체험 추가해줘",
    });
  };
  // 마을 올레 걷기 체험은 종류만 같고 카트가 아니다.
  const wrong = trip((await kart("act-015")).result);
  assert.equal(wrong.isValid, false);
  assert.equal(wrong.restored, true);
  assert.match(wrong.validationErrors.join(), /2일차 요청 장소 부족 .*카트/);
  assert.doesNotMatch(wrong.finalResponse, /요청을 반영해/);
  assert.deepEqual(wrong.itinerary, a.itinerary);

  const right = trip((await kart("act-014")).result);
  assert.ok(right.isValid, right.finalResponse);
  const planned = requests.filter(isPlan).at(-1)!;
  const marked = (
    payload(planned).candidates as { id: string; matches?: string[] }[]
  )
    .filter((c) => c.matches?.includes("카트"))
    .map((c) => c.id);
  assert.deepEqual(marked.sort(), ["act-001", "act-002", "act-014"]);
});

test("없는 소재와 불가능한 예산에는 일정 모델을 부르지 않는다", async () => {
  respond();
  const a = trip((await run("claude-gate")).result);
  const chat = { threadId, action: "chat" as const, message: "요청" };
  for (const patch of [
    {
      add: [
        { category: "activity", day: 2, count: 1, keyword: "스카이다이빙" },
      ],
    },
    { indoorDays: [5], maxVisitsPerDay: 0, keepPlaceIds: ["없는-ID"] },
    { budget: 10000 },
  ] as Partial<RequestPatch>[]) {
    respond(patch);
    requests = [];
    const b = trip((await run("claude-gate", chat)).result);
    assert.equal(requests.length, 1, "요청 해석 1회만");
    assert.deepEqual(b.itinerary, a.itinerary);
    assert.doesNotMatch(b.finalResponse, /요청을 반영해/);
  }
  // 메모가 없으면 예산을 바꿀 말도 없으므로 해석조차 하지 않는다.
  requests = [];
  const first = trip(
    (
      await run("claude-gate-new", {
        preferences: { ...preferences, budget: 10000 },
      })
    ).result,
  );
  assert.equal(first.isValid, false);
  assert.equal(requests.length, 0);
});

for (const [name, answer, message] of [
  ["401", { status: 401 }, /인증/],
  ["429", { status: 429 }, /한도/],
  ["JSON이 아닌 응답", { text: "안녕하세요" }, /형식/],
  ["스키마와 다른 응답", { json: { wrong: true } }, /형식/],
  [
    "스키마 강제 실패",
    { text: "{", stop: "schema_enforcement_failed" },
    /형식/,
  ],
  [
    "max_tokens로 잘린 응답",
    { text: '{"budget":', stop: "max_tokens" },
    /잘렸/,
  ],
  ["거절", { text: "", stop: "refusal" }, /거절/],
] as [string, Reply, RegExp][])
  test(`${name}: 실패로 알리고 Mock으로 대체하지 않으며 다음 요청은 복구된다`, async () => {
    reply = () => answer;
    const failed = await run("claude-fail");
    assert.ok("error" in failed.result);
    const last = failed.logs.at(-1)!;
    assert.deepEqual([last.nodeName, last.status], ["parseRequest", "error"]);
    assert.match(last.message!, message);
    assert.ok(!JSON.stringify(failed.logs).includes(key));
    respond();
    assert.ok(trip((await run("claude-fail")).result).isValid);
  });

test("잘린 도구 호출은 실행하지 않는다", async () => {
  respond({}, (b) =>
    b.output_config?.format
      ? null
      : { calls: [{ name: "searchPlaces", input: {} }], stop: "max_tokens" },
  );
  const { result, logs } = await run("claude-cut");
  assert.ok("error" in result);
  assert.match(logs.at(-1)!.message!, /잘렸/);
  assert.deepEqual(logs.at(-1)!.tools, []);
});

test("API: 설정 공개, 키 비노출, 키가 없으면 provider에 맞는 안내", async () => {
  const url = (path: string) => "http://localhost/api/" + path;
  const opened = await GET(new NextRequest(url("config")));
  const cookie = opened.headers.get("set-cookie")!.split(";")[0];
  const { provider, mock, mockSearch, model, embedding, configured } =
    await opened.json();
  assert.deepEqual(
    { provider, mock, mockSearch, model, embedding, configured },
    {
      provider: "anthropic",
      mock: false,
      mockSearch: true,
      model: "claude-opus-5-6",
      embedding: "Mock",
      configured: true,
    },
  );
  const generate = (notes = "") =>
    POST(
      new NextRequest(url("travel/generate"), {
        method: "POST",
        headers: { cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ ...preferences, notes }),
      }),
    );
  // sk- 형식이 아닌 키라도 값 자체를 찾아 가린다.
  process.env.ANTHROPIC_API_KEY = "plain-test-value-without-prefix";
  respond();
  const ok = await (
    await generate("메모 plain-test-value-without-prefix")
  ).text();
  assert.match(ok, /"type":"result"/);
  assert.ok(!ok.includes("plain-test-value-without-prefix"));
  reply = () => ({ status: 401 });
  const bad = await (await generate()).text();
  assert.match(bad, /"type":"error"/);
  assert.ok(!bad.includes(key));

  delete process.env.ANTHROPIC_API_KEY;
  requests = [];
  const missing = await generate();
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /ANTHROPIC_API_KEY/);
  process.env.ANTHROPIC_API_KEY = key;
  process.env.ENABLE_MOCK_SEARCH = "false";
  const noSearch = await generate();
  process.env.ENABLE_MOCK_SEARCH = "true";
  assert.equal(noSearch.status, 503);
  assert.match(
    (await noSearch.json()).error,
    /OPENAI_API_KEY.*ENABLE_MOCK_SEARCH/,
  );
  assert.equal(requests.length, 0);
});
