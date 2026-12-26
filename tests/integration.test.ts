// Mock 통합 테스트: Route → LangGraph → RAG 전체 흐름. 외부 네트워크는 차단한다.
import { describe, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { nodes, type Place, type Trip } from "../src/types";
import { family } from "./helpers";
import { generate, get, ndjson, pending, post, session, trip } from "./api";

process.env.ENABLE_MOCK_MODE = "true";
process.env.ENABLE_DEBUG_MODE = "true";
delete process.env.OPENAI_API_KEY;
globalThis.fetch = async () => {
  throw new Error("Mock 테스트에서 네트워크 호출 금지");
};

const ids = (t: Trip, day: number) =>
  t.itinerary[day - 1].visits.map((v) => v.place.id);
const visits = (t: Trip) => t.itinerary.flatMap((d) => d.visits);
const revise = (cookie: string, t: Trip, body: object) =>
  trip("travel/revise", { threadId: t.threadId, message: "", ...body }, cookie);

describe("Mock 통합", { skip: pending }, () => {
  beforeEach(() => {
    process.env.ENABLE_MOCK_MODE = "true";
    process.env.ENABLE_DEBUG_MODE = "true";
  });

  test("데이터 100건 이상, ID 고유", async () => {
    const res = await get("knowledge", await session());
    const places = (await res.json()) as Place[];
    assert.ok(places.length >= 100, String(places.length));
    assert.equal(new Set(places.map((p) => p.id)).size, places.length);
  });

  test("TC01/TC09/TC10/TC15 정상 생성, 노드 로그, 근거 ID, Tool 기록", async () => {
    const cookie = await session();
    const { trip: t, logs } = await generate(cookie, family());
    assert.equal(t.isValid, true, t.validationErrors.join(", "));
    assert.equal(t.itinerary.length, 3);
    assert.ok(t.budgetSummary.total <= 800000);
    const known = new Set(t.context.map((p) => p.id));
    for (const v of visits(t)) assert.ok(known.has(v.place.id), v.place.id);
    const seen = new Set(logs.map((l) => l.nodeName));
    for (const name of seen) assert.ok(nodes.includes(name), name);
    assert.ok(seen.has("finalizeItinerary"));
    assert.ok(!seen.has("requestUserAdjustment"));
    assert.ok(
      logs.some((l) => l.tools?.length),
      "Tool 실행 기록 없음",
    );
  });

  test("TC02 중학생 동반 액티비티 관심사가 반영된다", async () => {
    const { trip: t } = await generate(
      await session(),
      family({ interests: ["액티비티"], notes: "중학생 체험 위주" }),
    );
    assert.ok(visits(t).some((v) => v.place.category === "activity"));
  });

  test("TC03 실내 요청이면 실내 장소가 과반", async () => {
    const { trip: t } = await generate(
      await session(),
      family({ notes: "비 예보, 실내 위주로" }),
    );
    const all = visits(t);
    assert.ok(all.filter((v) => v.place.indoor).length * 2 > all.length);
  });

  test("TC04 빠듯한 예산은 2회 이내 재조정", async () => {
    const { trip: t } = await generate(
      await session(),
      family({ budget: 600000 }),
    );
    assert.ok(t.retryCount <= 2);
    if (t.isValid) assert.ok(t.budgetSummary.remaining >= 0);
    if (!t.isValid) assert.ok(t.validationErrors.length);
  });

  for (const [tc, p] of [
    ["TC05/TC17 불가능 예산", family({ budget: 10000 })],
    ["TC16 고정 비용 충돌", family({ hotelBooked: true, hotelPaid: 900000 })],
  ] as const)
    test(tc + ": 성공으로 위장하지 않고 조정 요청", async () => {
      const { trip: t, logs } = await generate(await session(), p);
      assert.equal(t.isValid, false);
      assert.ok(t.validationErrors.some((e) => e.includes("예산")));
      assert.ok(t.retryCount <= 2);
      assert.ok(logs.some((l) => l.nodeName === "requestUserAdjustment"));
    });

  test("TC06/TC25 둘째 날만 실내로 변경, 전후 보존", async () => {
    const cookie = await session();
    const { trip: a } = await generate(cookie, family());
    const { trip: b } = await trip(
      "chat",
      {
        threadId: a.threadId,
        action: "chat",
        message: "둘째 날 일정을 실내 위주로 바꿔줘",
      },
      cookie,
    );
    assert.ok(b.itinerary[1].visits.every((v) => v.place.indoor));
    assert.deepEqual(ids(b, 1), ids(a, 1));
    assert.deepEqual(ids(b, 3), ids(a, 3));
    assert.deepEqual(b.previousItinerary, a.itinerary);
    assert.deepEqual(b.previousBudget, a.budgetSummary);
  });

  test("TC07 고정 장소는 변경 후에도 같은 날짜에 남는다", async () => {
    const cookie = await session();
    const { trip: a } = await generate(cookie, family());
    const locked = ids(a, 2)[0];
    const { trip: b } = await revise(cookie, a, {
      action: "lock",
      placeId: locked,
    });
    const { trip: c } = await revise(cookie, b, {
      action: "chat",
      message: "둘째 날 일정을 실내 위주로 바꿔줘",
    });
    assert.ok(c.lockedPlaceIds.includes(locked));
    assert.ok(ids(c, 2).includes(locked));
  });

  test("TC14 장소 1건 교체는 다른 날에 영향 없음", async () => {
    const cookie = await session();
    const { trip: a } = await generate(cookie, family());
    const target = ids(a, 2)[0];
    const { trip: b } = await revise(cookie, a, {
      action: "replace",
      placeId: target,
    });
    assert.ok(!ids(b, 2).includes(target));
    assert.deepEqual(ids(b, 1), ids(a, 1));
    assert.deepEqual(ids(b, 3), ids(a, 3));
  });

  test("TC08/TC19 검색 유사도와 결과 없음", async () => {
    const cookie = await session();
    const found = await (
      await post("search", { query: "실내 체험", topK: 5 }, cookie)
    ).json();
    assert.ok(found.hits.length > 0 && found.hits.length <= 5);
    for (const h of found.raw)
      assert.ok(h.similarity >= -1 && h.similarity <= 1.000001);
    const none = await (
      await post("search", { query: "실내 체험", threshold: 1 }, cookie)
    ).json();
    assert.equal(none.hits.length, 0);
  });

  // 디스크 캐시 재사용은 tests/rag-cache.test.ts가 대역 임베딩으로 검증한다.
  test("TC13 Mock 재인덱싱은 임베딩·캐시 사용을 꾸며내지 않는다", async () => {
    const cookie = await session();
    await post("knowledge/index", {}, cookie);
    const again = await (await post("knowledge/index", {}, cookie)).json();
    assert.deepEqual(again, { cacheHits: 0, embedded: 0, model: "Mock" });
  });

  test("TC11/TC24 실제 모드 API 오류는 Mock으로 대체하지 않는다", async () => {
    const cookie = await session();
    process.env.ENABLE_MOCK_MODE = "false";
    process.env.OPENAI_API_KEY = "test-only-invalid";
    try {
      const lines = await ndjson(
        await post("travel/generate", family(), cookie),
      );
      assert.equal(lines.at(-1)!.type, "error");
      assert.ok(!JSON.stringify(lines).includes("test-only-invalid"));
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
    const res = await post("travel/generate", family(), cookie);
    assert.equal(res.status, 503);
  });

  test("TC12 다른 세션은 일정·로그를 볼 수 없다", async () => {
    const owner = await session();
    const other = await session();
    const { trip: t } = await generate(owner, family());
    assert.equal((await get("travel/" + t.threadId, owner)).status, 200);
    assert.equal((await get("travel/" + t.threadId, other)).status, 404);
    assert.equal((await get("workflow/" + t.runId, other)).status, 404);
    const res = await post(
      "travel/revise",
      { threadId: t.threadId, action: "chat", message: "변경" },
      other,
    );
    assert.equal(res.status, 404);
  });

  test("TC21 같은 세션 동시 요청은 409", async () => {
    const cookie = await session();
    const both = await Promise.all([
      post("travel/generate", family(), cookie),
      post("travel/generate", family(), cookie),
    ]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    await Promise.all(both.map((r) => r.text()));
  });

  test("TC22 debug off: 내부 정보 비노출", async () => {
    const cookie = await session();
    process.env.ENABLE_DEBUG_MODE = "false";
    assert.equal((await get("knowledge", cookie)).status, 403);
    assert.equal((await post("search", { query: "a" }, cookie)).status, 403);
    const { trip: t, logs } = await generate(cookie, family());
    assert.deepEqual(t.context, []);
    assert.deepEqual(t.executionLogs, []);
    assert.deepEqual(t.search.raw, []);
    for (const l of logs) assert.ok(!("input" in l) && !("tools" in l));
  });

  test("TC18/TC23 잘못된 입력은 400, 쿠키 없으면 401", async () => {
    const cookie = await session();
    const bad = family({ endDate: "2027-01-01" });
    assert.equal((await post("travel/generate", bad, cookie)).status, 400);
    assert.equal((await post("travel/revise", {}, cookie)).status, 400);
    assert.equal((await post("travel/generate", family())).status, 401);
  });

  test("브라우저 연결이 끊겨도 세션이 풀리고 결과가 저장된다", async () => {
    const cookie = await session();
    const res = await post("travel/generate", family(), cookie);
    const reader = res.body!.getReader();
    await reader.read();
    const running = await (await get("config", cookie)).json();
    assert.equal(running.busy, true);
    await reader.cancel();
    let status = 409;
    for (let i = 0; i < 100 && status === 409; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const next = await post("travel/generate", family(), cookie);
      status = next.status;
      await next.text();
    }
    assert.equal(status, 200);
    const { history, busy } = await (await get("config", cookie)).json();
    assert.equal(history.length, 2);
    assert.equal(busy, false);
  });

  test("URL이 아닌 Origin은 500이 아니라 403", async () => {
    const res = await post("travel/generate", family(), await session(), {
      origin: "null",
    });
    assert.equal(res.status, 403);
  });
});
