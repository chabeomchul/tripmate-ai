// 실제 AI 경로 테스트. 진짜 ChatOpenAI 클라이언트를 로컬 대역 서버에 연결해
// 구조화 출력, tool_calls → ToolMessage 왕복, 오류 처리를 과금 없이 확인한다. 모델 품질은 검증하지 않는다.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { defaults, type Log, type RequestInput, type Trip } from "@/types";
import { runTrip } from "@/lib/graph";
import { emptyPatch, type RequestPatch } from "@/lib/ai/schemas";
import { createTools, runTool, type ToolRecord } from "@/lib/tools";
import { places } from "@/lib/rag";

type Message = {
  role: string;
  content: string | null;
  tool_call_id?: string;
  tool_calls?: { id: string; function: { name: string } }[];
};
type Body = {
  model: string;
  messages: Message[];
  tools?: { function: { name: string } }[];
  tool_choice?: unknown;
  response_format?: { json_schema: { name: string; strict: boolean } };
};
type Reply =
  | { json: unknown }
  | { calls: { name: string; args: unknown }[] }
  | { text: string }
  | { status: number };
const key = "sk-test-only-0123456789abcdefghij";
let server: Server;
let requests: Body[] = [];
let reply: (body: Body) => Reply;

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      const body = JSON.parse(raw);
      if (req.url!.endsWith("/embeddings")) {
        const inputs: string[] = [body.input].flat();
        res.end(
          JSON.stringify({
            object: "list",
            model: body.model,
            data: inputs.map((text, index) => ({
              object: "embedding",
              index,
              embedding: vector(text),
            })),
            usage: { prompt_tokens: 1, total_tokens: 1 },
          }),
        );
        return;
      }
      requests.push(body);
      const answer = reply(body);
      if ("status" in answer) {
        res.statusCode = answer.status;
        res.end(
          JSON.stringify({ error: { message: "Incorrect API key: " + key } }),
        );
        return;
      }
      const calls = "calls" in answer ? answer.calls : [];
      res.end(
        JSON.stringify({
          id: "chatcmpl-test",
          object: "chat.completion",
          created: 0,
          model: body.model,
          choices: [
            {
              index: 0,
              finish_reason: calls.length ? "tool_calls" : "stop",
              message: {
                role: "assistant",
                content:
                  "json" in answer
                    ? JSON.stringify(answer.json)
                    : "text" in answer
                      ? answer.text
                      : null,
                ...(calls.length && {
                  tool_calls: calls.map((c, i) => ({
                    id: `call_${requests.length}_${i}`,
                    type: "function",
                    function: {
                      name: c.name,
                      arguments: JSON.stringify(c.args),
                    },
                  })),
                }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  process.env.OPENAI_API_KEY = key;
  process.env.ENABLE_MOCK_MODE = "false";
  process.env.OPENAI_MODEL = "test-default";
  process.env.OPENAI_PLANNER_MODEL = "test-planner";
  // 실제 임베딩 캐시와 섞이지 않도록 대역 모델 이름을 쓴다.
  process.env.OPENAI_EMBEDDING_MODEL = "test-embedding";
});
after(() => server.close());
beforeEach(() => {
  requests = [];
});
function vector(text: string) {
  const v = new Array<number>(32).fill(0.01);
  for (const char of text) v[char.charCodeAt(0) % 32] += 1;
  return v;
}
const schemaOf = (b: Body) => b.response_format?.json_schema.name;
const payload = (b: Body) => JSON.parse(b.messages[1].content!);
/** 후보에서 규칙적으로 고르는 대역 플래너 */
type Candidate = {
  id: string;
  category: string;
  cost: number;
  indoor: boolean;
};
function plan(b: Body) {
  const { candidates } = payload(b) as { candidates: Candidate[] };
  const pick = (category: string) =>
    candidates
      .filter((c) => c.category === category)
      .sort((x, y) => x.cost - y.cost);
  const indoor = pick("indoor");
  const food = pick("restaurant");
  return {
    hotelId: pick("hotel")[0]?.id ?? null,
    days: [1, 2, 3].map((day) => ({
      day,
      visits: [indoor[day - 1], food[day - 1]].map((c) => ({
        placeId: c.id,
        reason: "테스트 이유",
      })),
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
    if (schemaOf(b) === "travel_request")
      return { json: { ...emptyPatch(), ...patch } };
    if (schemaOf(b) === "itinerary_plan") return { json: plan(b) };
    if (schemaOf(b) === "revision_plan")
      return {
        json: {
          strategies: ["wider_search"],
          excludePlaceIds: [],
          query: "무료 산책",
          explanation: "다시 검색합니다.",
        },
      };
    const names = b.tools!.map((t) => t.function.name);
    if (b.messages.some((m) => m.role === "tool")) return { text: "완료" };
    if (names.includes("searchPlaces"))
      return {
        calls: [
          {
            name: "searchPlaces",
            args: { query: "실내 명소", category: "indoor" },
          },
          { name: "searchRestaurants", args: { query: "맛집" } },
        ],
      };
    const [a, c] = payload(b).candidates as Candidate[];
    return {
      calls: [
        {
          name: "calculateTravelTime",
          args: { fromId: "airport", toId: a.id },
        },
        { name: "calculateDistance", args: { fromId: a.id, toId: c.id } },
        { name: "calculateDistance", args: { fromId: a.id, toId: "없는-ID" } },
      ],
    };
  };
}
const threadId = "11111111-1111-4111-8111-111111111111";
const start: RequestInput = {
  preferences: {
    ...defaults,
    budget: 1000000,
    startDate: "2027-01-15",
    endDate: "2027-01-17",
  },
};
async function run(sessionId: string, input = start) {
  const logs: Log[] = [];
  const trip = await runTrip({
    input,
    sessionId,
    threadId,
    runId: crypto.randomUUID(),
    emit: (log) => logs.push(log),
  }).catch((error: unknown) => ({ error, logs }));
  return { result: trip, logs };
}
function trip(value: unknown): Trip {
  assert.ok(
    value && typeof value === "object" && "itinerary" in value,
    String((value as { error?: unknown }).error),
  );
  return value as Trip;
}

test("도구 호출과 결과가 모델에 돌아가고 구조화된 계획이 확정된다", async () => {
  respond();
  const { result, logs } = await run("llm-ok");
  const t = trip(result);
  assert.ok(t.isValid, t.finalResponse);
  assert.equal(t.search.model, "test-embedding");

  // 모든 구조화 요청은 strict 스키마이고, 역할별 모델을 사용한다.
  for (const b of requests.filter(schemaOf))
    assert.equal(b.response_format!.json_schema.strict, true);
  assert.equal(
    requests.find((b) => schemaOf(b) === "travel_request")!.model,
    "test-default",
  );
  assert.equal(
    requests.find((b) => schemaOf(b) === "itinerary_plan")!.model,
    "test-planner",
  );
  assert.equal(requests.find((b) => b.tools)!.tool_choice, "required");

  // 두 번째 모델 호출에 첫 호출의 모든 ID에 대한 ToolMessage가 있어야 한다.
  const followUp = requests.find((b) =>
    b.messages.some((m) => m.role === "tool"),
  )!;
  const asked = followUp.messages
    .flatMap((m) => m.tool_calls ?? [])
    .map((c) => c.id);
  const answered = followUp.messages.filter((m) => m.role === "tool");
  assert.deepEqual(
    answered.map((m) => m.tool_call_id),
    asked,
  );
  assert.ok(JSON.parse(answered[0].content!).places.length);
  // 최종 계획 호출도 계산 도구의 결과를 보고 답한다.
  const final = requests.find((b) => schemaOf(b) === "itinerary_plan")!;
  assert.ok(
    final.messages.some(
      (m) => m.role === "tool" && m.content!.includes("minutes"),
    ),
  );

  const tools = (name: string) =>
    logs.find((l) => l.nodeName === name && l.status !== "running")!
      .tools as ToolRecord[];
  const fromModel = tools("retrievePlaces").filter(
    (x) => x.actor === "llm:test-planner",
  );
  assert.deepEqual(
    fromModel.map((x) => x.callId),
    asked,
  );
  assert.ok(
    tools("retrievePlaces").some((x) => x.actor === "graph"),
    "빠진 숙소 검색 보충",
  );
  // 검색되지 않은 ID는 도구에서도 거부된다.
  const rejected = tools("generateItinerary").filter(
    (x) => x.status === "error",
  );
  assert.equal(rejected.length, 1);
  const usage = logs.find(
    (l) => l.nodeName === "retrievePlaces" && l.tokenUsage,
  )!;
  assert.deepEqual(usage.tokenUsage, { input: 20, output: 10, total: 30 });
});

test("검색 외 ID는 차단되어 재시도하고, 고쳐지면 성공한다", async () => {
  let plans = 0;
  respond({}, (b) => {
    if (schemaOf(b) !== "itinerary_plan" || plans++) return null;
    const bad = plan(b);
    bad.days[1].visits[0].placeId = "made-up-id";
    return { json: bad };
  });
  const { result, logs } = await run("llm-unknown");
  const t = trip(result);
  assert.ok(t.isValid, t.finalResponse);
  assert.equal(t.retryCount, 1);
  assert.ok(
    logs.some((l) =>
      JSON.stringify(l.output ?? "").includes("검색 외 장소 차단 made-up-id"),
    ),
  );
});

test("대화 수정은 모델이 다른 날을 바꿔도 요청하지 않은 날을 보존한다", async () => {
  respond();
  const a = trip((await run("llm-chat")).result);
  respond(
    { add: [{ category: "cafe", day: 2, count: 1, keyword: null }] },
    (b) => {
      if (schemaOf(b) !== "itinerary_plan") return null;
      const { candidates, current } = payload(b);
      const cafe = candidates.find((c: Candidate) => c.category === "cafe");
      const next = structuredClone(current);
      next[0].visits = [];
      next[1].visits.push({ placeId: cafe.id, reason: "카페" });
      return { json: { hotelId: null, days: next } };
    },
  );
  const b = trip(
    (
      await run("llm-chat", {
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

for (const cause of ["예산 초과", "검색 외 장소"])
  test(`대화 수정이 재조정돼도 요청하지 않은 날과 숙소를 보존한다: ${cause}`, async () => {
    respond();
    const session = "llm-scope-" + cause;
    const total = trip((await run(session)).result).budgetSummary.total;
    const a = trip(
      (
        await run(session, {
          preferences: { ...start.preferences, budget: total + 30000 },
        })
      ).result,
    );
    assert.ok(a.isValid, a.finalResponse);
    const target = a.itinerary[1].visits[0].place.id;
    const used = a.itinerary.flatMap((d) => d.visits.map((v) => v.place.id));
    let plans = 0;
    respond({ replacePlaceIds: [target] }, (b) => {
      if (schemaOf(b) === "revision_plan") {
        // 알려 주었는데도 숙소를 바꾸려 하면 하지 않을 일을 로그에 쓰지 않는다.
        return {
          json: {
            strategies: ["cheaper_hotel"],
            excludePlaceIds: [],
            query: "",
            explanation: "저렴한 숙소로 바꿉니다.",
          },
        };
      }
      if (schemaOf(b) !== "itinerary_plan") return null;
      const { candidates, current } = payload(b);
      const indoor = (candidates as Candidate[])
        .filter((c) => c.category === "indoor" && !used.includes(c.id))
        .sort((x, y) => x.cost - y.cost);
      const next = structuredClone(current);
      const retry = plans++ > 0;
      next[1].visits[0].placeId = retry
        ? indoor[0].id
        : cause === "예산 초과"
          ? (candidates as Candidate[])
              .filter((c) => c.category !== "hotel" && !used.includes(c.id))
              .sort((x, y) => y.cost - x.cost)[0].id
          : "made-up-id";
      // 재시도에서 모델이 다른 날과 숙소까지 바꾸려 한다.
      if (retry) {
        next[0].visits.reverse();
        next[2].visits.pop();
      }
      const hotel = (candidates as Candidate[]).findLast(
        (c) => c.category === "hotel" && c.id !== a.hotel!.id,
      );
      return { json: { hotelId: hotel?.id ?? null, days: next } };
    });
    const { result, logs } = await run(session, {
      threadId,
      action: "chat",
      message: "둘째 날 첫 장소를 바꿔줘",
    });
    const asked = requests
      .filter((r) => /revision_plan|itinerary_plan/.test(schemaOf(r) ?? ""))
      .map(payload)
      .slice(-3);
    assert.equal(asked.length, 3, "계획, 재조정, 다시 계획");
    for (const input of asked) {
      assert.equal(input.hotelFixed, true);
      assert.deepEqual(input.editDays, [2]);
    }
    assert.equal(asked[2].currentHotelId, a.hotel!.id);
    assert.doesNotMatch(
      logs
        .filter((l) => l.nodeName === "reviseItinerary")
        .map((l) => l.message)
        .join(),
      /저렴한 숙소/,
    );
    const b = trip(result);
    assert.ok(b.isValid, b.finalResponse);
    assert.equal(b.retryCount, 1, b.finalResponse);
    assert.notEqual(b.itinerary[1].visits[0].place.id, target);
    assert.deepEqual(b.itinerary[0], a.itinerary[0]);
    assert.deepEqual(b.itinerary[2], a.itinerary[2]);
    assert.equal(b.hotel?.id, a.hotel?.id);
  });

test("날짜 없는 추가가 예산을 넘으면 다른 날로 넓히지 않고 예산 때문이라고 알린다", async () => {
  respond();
  const session = "llm-add-budget";
  const total = trip((await run(session)).result).budgetSummary.total;
  const a = trip(
    (
      await run(session, {
        preferences: { ...start.preferences, budget: total + 1000 },
      })
    ).result,
  );
  assert.ok(a.isValid, a.finalResponse);
  const scopes: number[][] = [];
  let plans = 0;
  respond(
    { add: [{ category: "activity", day: null, count: 1, keyword: null }] },
    (b) => {
      if (schemaOf(b) !== "itinerary_plan") return null;
      const { candidates, editDays } = payload(b);
      scopes.push(editDays);
      const next = structuredClone(
        a.itinerary.map((d) => ({
          day: d.day,
          visits: d.visits.map((v) => ({
            placeId: v.place.id,
            reason: v.reason,
          })),
        })),
      );
      const paid = (candidates as Candidate[])
        .filter((c) => c.category === "activity")
        .sort((x, y) => y.cost - x.cost)[0];
      // 두 번째 시도에서는 비용만 맞추려고 요청한 장소를 빠뜨린다.
      if (plans++ !== 1)
        next[editDays[0] - 1].visits.push({ placeId: paid.id, reason: "체험" });
      return { json: { hotelId: a.hotel!.id, days: next } };
    },
  );
  const b = trip(
    (await run(session, { threadId, action: "chat", message: "체험 추가" }))
      .result,
  );
  assert.equal(b.restored, true, b.finalResponse);
  assert.equal(scopes.length, 3);
  for (const days of scopes) assert.deepEqual(days, scopes[0]);
  assert.equal(scopes[0].length, 1);
  assert.match(b.finalResponse, /예산 [\d,]+원이 부족해/);
  assert.ok(
    b.finalResponse.includes(`${scopes[0][0]}일차 안에서만`),
    b.finalResponse,
  );
  assert.doesNotMatch(b.finalResponse, /실내·종류·추가 조건을 완화/);
  assert.deepEqual(b.itinerary, a.itinerary);
});

test("인증 오류는 Mock으로 대체되지 않고 로그에 키를 남기지 않으며, 다음 요청은 복구된다", async () => {
  reply = () => ({ status: 401 });
  const failed = await run("llm-auth");
  assert.ok("error" in failed.result);
  assert.equal(failed.logs.at(-1)!.status, "error");
  assert.ok(!JSON.stringify(failed.logs).includes(key));
  respond();
  assert.ok(trip((await run("llm-auth")).result).isValid);
});

test("수정 도중 실패해도 이전 일정에서 다시 이어진다", async () => {
  respond();
  const a = trip((await run("llm-resume")).result);
  respond({ lowCost: true, budget: 700000 }, (b) =>
    schemaOf(b) === "itinerary_plan" ? { json: { wrong: true } } : null,
  );
  const chat = { threadId, action: "chat" as const, message: "저렴하게" };
  const failed = await run("llm-resume", chat);
  assert.ok("error" in failed.result, "형식이 틀린 응답은 실패로 처리");
  assert.match(failed.logs.at(-1)!.message!, /형식/);
  respond();
  const b = trip(
    (await run("llm-resume", { ...chat, message: "그대로 확인" })).result,
  );
  assert.ok(b.isValid);
  assert.deepEqual(b.itinerary, a.itinerary);
  assert.equal(b.preferences.budget, 1000000);
});

test("도구 6개의 정의와 실행", async () => {
  const [a, b] = places.filter((p) => p.category === "restaurant");
  const known = new Map([a, b].map((p) => [p.id, p]));
  const tools = createTools({
    preferences: (start as { preferences: typeof defaults }).preferences,
    exclude: [],
    known,
    results: [],
  });
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      "searchPlaces",
      "searchRestaurants",
      "calculateDistance",
      "calculateTravelTime",
      "calculateTravelBudget",
      "checkOpeningHours",
    ],
  );
  const records: ToolRecord[] = [];
  const call = (name: string, args: Record<string, unknown>) =>
    runTool(tools, { id: name, name, args }, "test", (r) => records.push(r));
  await call("calculateDistance", { fromId: a.id, toId: b.id });
  await call("calculateTravelTime", { fromId: "airport", toId: b.id });
  await call("calculateTravelBudget", {
    hotelId: null,
    days: [{ day: 1, placeIds: [a.id, b.id] }],
  });
  await call("checkOpeningHours", {
    placeId: a.id,
    arrival: "03:00",
    departure: "04:00",
  });
  assert.ok(records.every((r) => r.status === "success" && r.durationMs >= 0));
  assert.deepEqual((records[3].output as { open: boolean }).open, false);
  const bad = await call("checkOpeningHours", { placeId: a.id });
  assert.equal(bad.status, "error");
});
