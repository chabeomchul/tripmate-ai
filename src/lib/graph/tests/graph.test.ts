// 그래프 Mock 통합 테스트. 실행: pnpm exec tsx --test src/lib/graph/tests/*.test.ts
import { before, test } from "node:test";
import assert from "node:assert/strict";
import {
  defaults,
  type Log,
  type Preferences,
  type RequestInput,
  type Trip,
} from "@/types";
import { runTrip } from "@/lib/graph";
import { interpretLocally } from "@/lib/graph/interpret";
import { missingInterests } from "@/lib/graph/rules";
import { noConstraints } from "@/lib/graph/state";
import { places } from "@/lib/rag";

before(() => {
  process.env.ENABLE_MOCK_MODE = "true";
  delete process.env.OPENAI_API_KEY;
  globalThis.fetch = async () => {
    throw new Error("Mock 테스트에서 네트워크 호출 금지");
  };
});
const trip = (over: Partial<Preferences> = {}): Preferences => ({
  ...defaults,
  startDate: "2027-01-15",
  endDate: "2027-01-17",
  ...over,
});
/** 한 사용자의 대화를 흉내 낸다. */
function conversation(sessionId: string = crypto.randomUUID()) {
  const threadId = crypto.randomUUID();
  let events: Log[] = [];
  async function run(input: RequestInput) {
    events = [];
    return runTrip({
      input,
      sessionId,
      threadId,
      runId: crypto.randomUUID(),
      emit: (log) => events.push(log),
    });
  }
  return {
    sessionId,
    threadId,
    events: () => events,
    start: (over: Partial<Preferences> = {}) =>
      run({ preferences: trip(over) }),
    chat: (message: string) => run({ threadId, action: "chat", message }),
    act: (
      action: "lock" | "unlock" | "delete" | "replace",
      placeId: string,
      message = "",
    ) => run({ threadId, action, placeId, message }),
  };
}
const ids = (t: Trip, day?: number) =>
  t.itinerary
    .filter((d) => !day || d.day === day)
    .flatMap((d) => d.visits.map((v) => v.place.id));
const visits = (t: Trip) => t.itinerary.flatMap((d) => d.visits);
const valid = (t: Trip) => assert.ok(t.isValid, t.finalResponse);

test("기본 2박 3일은 유효하고 노드 순서와 로그가 실제 실행과 일치한다", async () => {
  const c = conversation();
  const t = await c.start();
  valid(t);
  assert.equal(t.itinerary.length, 3);
  assert.ok(t.hotel);
  assert.ok(ids(t).length >= 9);
  if (t.retryCount === 0)
    assert.deepEqual(
      t.executionLogs.map((l) => l.nodeName),
      [
        "parseRequest",
        "retrievePlaces",
        "rankPlaces",
        "generateItinerary",
        "buildSchedule",
        "calculateBudget",
        "validateItinerary",
        "finalizeItinerary",
      ],
    );
  // 시작 이벤트마다 같은 실행 ID의 종료 이벤트가 하나씩 있어야 한다.
  for (const log of t.executionLogs) {
    const pair = c
      .events()
      .filter((e) => e.nodeExecutionId === log.nodeExecutionId);
    assert.deepEqual(
      pair.map((e) => e.status === "running"),
      [true, false],
    );
    assert.equal(log.runId, t.runId);
    assert.equal(typeof log.durationMs, "number");
    assert.ok(log.nextNode && log.branchReason && log.stateDiff);
    assert.equal(log.tokenUsage, undefined, "Mock은 토큰을 꾸며내지 않는다");
  }
  const search = t.executionLogs[1].tools as {
    callId: string;
    actor: string;
  }[];
  assert.ok(
    search.length && search.every((x) => x.callId && x.actor === "graph:mock"),
  );
  assert.deepEqual(
    ids(await conversation().start()),
    ids(t),
    "결정적이어야 한다",
  );
});

test("청소년 가족 체험", async () => {
  const t = await conversation().start({
    children: 1,
    budget: 1000000,
    notes: "중학생 아이와 체험 위주",
  });
  valid(t);
  assert.ok(visits(t).some((v) => v.place.category === "activity"));
});

test("우천·실내 메모는 모든 날에 적용된다", async () => {
  const t = await conversation().start({ notes: "비 예보, 실내 위주로" });
  valid(t);
  assert.ok(visits(t).every((v) => v.place.indoor && v.place.rainAvailable));
});

test("낮은 예산은 무료·저비용 재검색으로 해결한다", async () => {
  const c = conversation();
  const t = await c.start({ budget: 420000 });
  valid(t);
  assert.ok(t.retryCount >= 1 && t.retryCount <= 2);
  assert.ok(
    t.executionLogs.every((l) => l.nodeName !== "requestUserAdjustment"),
  );
  const retry = t.executionLogs.filter(
    (l) => l.nodeName === "retrievePlaces",
  )[1];
  assert.ok(
    (retry.tools as { input: { preferFree?: boolean } }[]).every(
      (x) => x.input.preferFree,
    ),
  );
});

test("맞출 수 없는 예산은 2회 재시도 후 안내하고, 예산을 올리면 복구된다", async () => {
  const c = conversation();
  const failed = await c.start({ budget: 315000, notes: "카트 추가" });
  assert.equal(failed.isValid, false);
  assert.equal(failed.retryCount, 2);
  assert.ok(failed.validationErrors.some((e) => e.startsWith("예산 초과")));
  assert.equal(failed.executionLogs.at(-1)!.nodeName, "requestUserAdjustment");
  const fixed = await c.chat("예산을 80만원으로 올려줘");
  valid(fixed);
  assert.equal(fixed.preferences.budget, 800000);
  assert.equal(fixed.executionLogs[0].retryCount, 0);
});

test("둘째 날만 실내로 바꾸고 나머지 날은 보존한다", async () => {
  const c = conversation();
  const a = await c.start();
  const b = await c.chat("비 예보가 있어. 둘째 날 일정을 실내 위주로 바꿔줘");
  valid(b);
  assert.ok(b.itinerary[1].visits.every((v) => v.place.indoor));
  assert.deepEqual(ids(b, 1), ids(a, 1));
  assert.deepEqual(ids(b, 3), ids(a, 3));
  for (const v of a.itinerary[1].visits.filter(
    (v) => v.place.indoor && v.place.rainAvailable,
  ))
    assert.ok(ids(b, 2).includes(v.place.id), "조건에 맞는 타일은 유지");
  assert.deepEqual(b.previousItinerary, a.itinerary);
  assert.deepEqual(b.previousBudget, a.budgetSummary);
  // 조건은 이후 대화에도 이어진다.
  // 실내 관광지는 세 곳뿐이라 남은 후보가 없을 수 있어, 후보가 많은 실내 명소를 바꾼다.
  const museum = b.itinerary[1].visits.find(
    (v) => v.place.category === "indoor",
  )!;
  const d = await c.act("replace", museum.place.id);
  valid(d);
  assert.ok(d.itinerary[1].visits.every((v) => v.place.indoor));
});

test("예산 60만원, 카페 추가, 체험, 15시 공항, 방문 수 제한을 이어서 반영한다", async () => {
  const c = conversation();
  await c.start({ budget: 1000000 });
  let t = await c.chat("예산을 60만원으로 줄여줘");
  valid(t);
  assert.ok(t.budgetSummary.total <= 600000);
  const count = (x: Trip, category: string) =>
    visits(x).filter((v) => v.place.category === category).length;

  let last = t;
  t = await c.chat("카페 추가해줘");
  valid(t);
  assert.equal(count(t, "cafe"), count(last, "cafe") + 1);
  last = t;
  t = await c.chat("아이들이 좋아할 체험을 추가해줘");
  valid(t);
  assert.ok(count(t, "activity") > count(last, "activity"));
  t = await c.chat("마지막 날 15시까지 공항에 가야 해");
  valid(t);
  assert.equal(t.preferences.departure, "15:00");
  assert.ok(t.itinerary[2].endArrival <= "13:30");
  t = await c.chat("하루 방문은 4곳까지만");
  valid(t);
  assert.ok(t.itinerary.every((d) => d.visits.length <= 4));
  assert.ok(count(t, "cafe") >= 1 && count(t, "activity") >= 1);
  assert.equal(t.preferences.budget, 600000);
});

test("카트를 유지하며 나머지를 실내로 바꾼다", async () => {
  const c = conversation();
  const a = await c.start({
    budget: 1500000,
    notes: "둘째 날 카트 체험 추가",
  });
  valid(a);
  const kart = a.itinerary[1].visits.find((v) =>
    (v.place.name + v.place.tags).includes("카트"),
  );
  assert.ok(kart, a.finalResponse);
  const b = await c.chat("카트는 유지하고 둘째 날 나머지는 실내로 바꿔줘");
  valid(b);
  assert.ok(b.lockedPlaceIds.includes(kart.place.id));
  assert.ok(ids(b, 2).includes(kart.place.id));
  assert.ok(
    b.itinerary[1].visits.every(
      (v) => v.place.indoor || v.place.id === kart.place.id,
    ),
  );
});

test("고정·해제·삭제·교체가 이후 요청에도 유지된다", async () => {
  const c = conversation();
  const a = await c.start({ budget: 1200000 });
  const [locked, target] = ids(a, 2);
  const b = await c.act("lock", locked);
  valid(b);
  assert.deepEqual(ids(b), ids(a));
  assert.deepEqual(b.lockedPlaceIds, [locked]);

  const d = await c.act("replace", target);
  valid(d);
  assert.ok(!ids(d).includes(target));
  assert.equal(ids(d, 2).length, ids(a, 2).length);
  assert.deepEqual([ids(d, 1), ids(d, 3)], [ids(a, 1), ids(a, 3)]);

  const removed = ids(d, 1)[1];
  const e = await c.act("delete", removed);
  valid(e);
  assert.deepEqual(
    ids(e, 1),
    ids(d, 1).filter((id) => id !== removed),
  );

  const f = await c.chat("더 저렴하게 바꿔줘");
  valid(f);
  assert.ok(ids(f, 2).includes(locked));
  assert.ok(!ids(f).includes(removed) && !ids(f).includes(target));
  assert.ok(f.budgetSummary.total < e.budgetSummary.total);

  const g = await c.act("unlock", locked);
  valid(g);
  assert.deepEqual(g.lockedPlaceIds, []);
  assert.deepEqual(ids(g), ids(f));
});

test("불가능한 변경은 적용하지 않고 이전 유효 일정을 지킨다", async () => {
  const c = conversation();
  const a = await c.start();
  const b = await c.chat("예산을 315000원으로 줄여줘. 카트 추가해줘");
  assert.equal(b.isValid, false);
  assert.equal(b.retryCount, 2);
  assert.deepEqual(b.itinerary, a.itinerary);
  assert.equal(b.preferences.budget, a.preferences.budget);
  assert.match(b.finalResponse, /이전 일정을 유지/);
  assert.equal(a.restored, false);
  assert.equal(b.restored, true);
  valid(await c.chat("카페 추가해줘"));
});

test("해석하지 못한 요청은 성공으로 꾸미지 않고 알린다", async () => {
  const c = conversation();
  const a = await c.start();
  const b = await c.chat("음 글쎄요");
  assert.deepEqual(ids(b), ids(a));
  assert.match(b.finalResponse, /반영하지 못한 요청/);
});

test("스레드와 세션별로 상태가 격리된다", async () => {
  const a = conversation();
  const b = conversation();
  const [x, y] = await Promise.all([a.start(), b.start({ budget: 1500000 })]);
  await a.act("lock", ids(x)[0]);
  assert.deepEqual((await b.chat("하루 4곳까지만")).lockedPlaceIds, []);
  assert.equal(y.preferences.budget, 1500000);
  // 같은 threadId라도 세션이 다르면 저장된 여행이 없다.
  await assert.rejects(
    runTrip({
      input: { threadId: a.threadId, action: "chat", message: "카페 추가" },
      sessionId: b.sessionId,
      threadId: a.threadId,
      runId: crypto.randomUUID(),
      emit: () => {},
    }),
  );
});

test("여러 기간·인원·수단에서 거짓 성공이 없다", async () => {
  const cases: Partial<Preferences>[] = [
    { endDate: "2027-01-15" },
    { endDate: "2027-01-18", budget: 1200000 },
    { endDate: "2027-01-21", budget: 3000000 },
    { transportation: "대중교통", budget: 1000000 },
    { transportation: "택시", budget: 1500000 },
    { travelStyle: "여유롭게" },
    { travelStyle: "알차게", budget: 1500000 },
    { hotelBooked: true, hotelPaid: 200000 },
    { interests: ["카페 투어"], arrival: "14:00", departure: "13:00" },
    { adults: 6, budget: 3000000 },
  ];
  await Promise.all(
    cases.map(async (over) => {
      const t = await conversation().start(over);
      assert.ok(t.isValid, JSON.stringify(over) + t.finalResponse);
      assert.equal(new Set(ids(t)).size, ids(t).length);
      assert.ok(t.budgetSummary.remaining >= 0);
    }),
  );
});

test("고정 때문에 조건을 적용하지 못하면 이유를 알리고, 해제하면 적용한다", async () => {
  const c = conversation();
  const a = await c.start();
  const outdoor = a.itinerary[1].visits.find((v) => !v.place.indoor)!.place;
  await c.act("lock", outdoor.id);
  const b = await c.chat("둘째 날을 실내로 바꿔줘");
  valid(b);
  assert.ok(ids(b, 2).includes(outdoor.id));
  assert.ok(b.finalResponse.includes(`2일차 "${outdoor.name}": 야외 장소라`));
  // 같은 안내를 관련 없는 다음 요청에서 반복하지 않는다.
  const d = await c.act("lock", ids(b, 1)[0]);
  assert.ok(!d.finalResponse.includes("야외 장소라"));
  const e = await c.act("unlock", outdoor.id);
  valid(e);
  assert.ok(e.itinerary[1].visits.every((v) => v.place.indoor));
  assert.deepEqual([ids(e, 1), ids(e, 3)], [ids(b, 1), ids(b, 3)]);
});

test("액티비티 관심사는 예산 안에서 지키고, 못 넣으면 이유를 알린다", async () => {
  const has = (t: Trip) =>
    visits(t).some((v) => v.place.category === "activity");
  const styles = ["여유롭게", "보통", "알차게"] as const;
  for (const travelStyle of styles)
    for (const budget of [600000, 700000, 800000, 1000000]) {
      const t = await conversation().start({
        children: 1,
        interests: ["자연경관", "액티비티"],
        travelStyle,
        budget,
      });
      valid(t);
      assert.ok(has(t), `${travelStyle} ${budget}: ${t.finalResponse}`);
    }
  // 걸어서 다니는 당일 여행이라 예산 안의 체험 장소까지 갈 수 없는 상황
  const t = await conversation().start({
    interests: ["액티비티"],
    transportation: "도보",
    endDate: "2027-01-15",
    budget: 25000,
  });
  valid(t);
  assert.ok(!has(t));
  assert.match(t.finalResponse, /관심사 "액티비티" 장소를 넣지 못했습니다/);
  // 남는 예산보다 비싼 후보만 있으면 금액을 밝힌다.
  const paid = places.filter(
    (place) => place.category === "activity" && place.adultPrice >= 25000,
  );
  const [reason] = missingInterests({
    preferences: t.preferences,
    constraints: noConstraints,
    itinerary: t.itinerary,
    context: paid,
    budget: { ...t.budgetSummary, remaining: 1000 },
    committed: null,
  });
  assert.match(reason, /가장 저렴한 후보도 50,000원이라 남는 예산 1,000원/);
});

test("Mock 해석기 표현", () => {
  const read = (text: string) =>
    interpretLocally(text, { dayCount: 3, itinerary: [] }, 3);
  assert.equal(read("예산 60만원으로 줄여줘").budget, 600000);
  assert.equal(read("1인당 예산 20만원").budget, 600000);
  assert.equal(read("입장료 1만원 이하로").budget, null);
  assert.equal(read("마지막 날 오후 3시 공항").departure, "15:00");
  assert.equal(read("첫날 11시 제주 도착").arrival, "11:00");
  assert.equal(read("하루 세 곳만 방문").maxVisitsPerDay, 3);
  assert.deepEqual(read("셋째 날은 비가 온대").rainDays, [3]);
  assert.deepEqual(read("카페 가고 싶어").add[0]?.category, "cafe");
  assert.deepEqual(read("카페는 빼줘").avoidCategories, ["cafe"]);
  assert.equal(read("야외도 괜찮아").clearWeather, true);
});

test("음식점이 두 곳인 날은 저녁에 먹고, 다른 날을 바꿔도 시각이 유지된다", async () => {
  let checked = 0;
  let preserved = 0;
  for (const budget of [600000, 800000, 1500000]) {
    const c = conversation();
    const a = await c.start({ children: 1, budget });
    valid(a);
    for (const d of a.itinerary.slice(0, -1)) {
      const meals = d.visits.filter((v) => v.place.category === "restaurant");
      if (meals.length < 2) continue;
      checked++;
      assert.ok(meals.at(-1)!.arrival >= "17:00", meals.at(-1)!.arrival);
      assert.ok(d.endArrival <= a.preferences.dayEnd);
    }
    const b = await c.chat("둘째 날을 실내로 바꿔줘");
    valid(b);
    preserved++;
    assert.deepEqual(
      [b.itinerary[0], b.itinerary[2]],
      [a.itinerary[0], a.itinerary[2]],
    );
  }
  assert.ok(checked > 0 && preserved > 0);
});

test("한 곳 교체가 예산을 넘어 재조정돼도 다른 날과 숙소는 그대로다", async () => {
  const first = await conversation().start({ children: 1, budget: 800000 });
  valid(first);
  // 남는 예산이 없게 맞춰, 더 비싼 곳으로 바꾸면 반드시 예산을 넘게 한다.
  const budget = first.budgetSummary.total;
  let retried = 0;
  for (const { day, index } of first.itinerary.flatMap((d) =>
    d.visits.map((_, index) => ({ day: d.day, index })),
  )) {
    const c = conversation();
    const a = await c.start({ children: 1, budget });
    valid(a);
    const target = ids(a, day)[index];
    if (!target) continue;
    const b = await c.act("replace", target);
    retried += b.retryCount;
    const others = (t: Trip) => t.itinerary.filter((d) => d.day !== day);
    assert.deepEqual(others(b), others(a), b.finalResponse);
    assert.equal(b.hotel?.id, a.hotel?.id);
    if (b.isValid && !b.restored) assert.ok(!ids(b).includes(target));
    else assert.deepEqual(ids(b), ids(a), "못 바꾸면 이전 일정을 지킨다");
  }
  assert.ok(retried > 0, "예산 초과 재조정을 거치지 않음");
});

test("재조정이 방금 교체해 넣은 장소를 다시 빼서 교체를 거절하지 않는다", async () => {
  const c = conversation();
  const a = await c.start({ children: 1, budget: 800000 });
  valid(a);
  const target = a.itinerary[2].visits.find((v) =>
    v.place.name.includes("민속자연사박물관"),
  );
  assert.ok(target, ids(a, 3).join());
  const b = await c.act("replace", target.place.id);
  valid(b);
  assert.ok(b.retryCount > 0, "예산 초과 재조정을 거치지 않음");
  assert.ok(!ids(b, 3).includes(target.place.id));
  assert.ok(
    b.itinerary[2].visits.some(
      (v) => v.place.category === "indoor" && !ids(a).includes(v.place.id),
    ),
  );
  assert.deepEqual(b.itinerary.slice(0, 2), a.itinerary.slice(0, 2));
  const revise = c.events().filter((l) => l.nodeName === "reviseItinerary");
  assert.doesNotMatch(revise.map((l) => l.message).join(), /저렴한 숙소/);
});
