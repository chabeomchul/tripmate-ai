// 회귀 테스트: 빠진 소재, 버려진 해석 값, 불가능한 예산을 성공이나 반복 시도로 숨기지 않는다.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { defaults, days, type Preferences, type Trip } from "@/types";
import { buildEdges, narrow, wide } from "@/components/dev/graph-layout";
import { emptyPatch, type RequestPatch } from "@/lib/ai/schemas";
import { graph, runTrip } from "@/lib/graph";
import { interpretLocally } from "@/lib/graph/interpret";
import { applyPatch, settleNamed } from "@/lib/graph/request";
import { matchesKeyword, minimumBudget } from "@/lib/graph/rules";
import {
  emptySearch,
  noConstraints,
  type Committed,
  type Constraints,
} from "@/lib/graph/state";
import { places } from "@/lib/rag";

before(() => {
  process.env.ENABLE_MOCK_MODE = "true";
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
function conversation() {
  const threadId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const run = (input: Parameters<typeof runTrip>[0]["input"]) =>
    runTrip({
      input,
      sessionId,
      threadId,
      runId: crypto.randomUUID(),
      emit: () => {},
    });
  return {
    start: (over: Partial<Preferences> = {}) =>
      run({ preferences: trip(over) }),
    chat: (message: string) => run({ threadId, action: "chat", message }),
    replace: (placeId: string, message: string) =>
      run({ threadId, action: "replace", placeId, message }),
  };
}
const visits = (t: Trip) =>
  t.itinerary.flatMap((d) => d.visits.map((v) => v.place));
const ids = (t: Trip) => visits(t).map((place) => place.id);
const path = (t: Trip) => t.executionLogs.map((l) => l.nodeName);
const valid = (t: Trip) => assert.ok(t.isValid, t.finalResponse);
function base(t: Trip, constraints: Partial<Constraints> = {}): Committed {
  return {
    preferences: t.preferences,
    constraints: { ...noConstraints, ...constraints },
    locks: [],
    search: emptySearch,
    context: t.context,
    itinerary: t.itinerary,
    hotel: t.hotel ?? null,
    budget: t.budgetSummary,
    isValid: true,
  };
}
const apply = (from: Committed, patch: Partial<RequestPatch>) =>
  applyPatch(from, from.preferences, { ...emptyPatch(), ...patch });
const add = (
  keyword: string | null,
  day: number | null = null,
  category: RequestPatch["add"][number]["category"] = "activity",
  count = 1,
) => ({ category, day, count, keyword });

// ---- 1. 소재 ----
test("소재 비교는 띄어쓰기와 '체험' 같은 일반어를 무시한다", () => {
  const kart = places.find((p) => p.id === "act-001")!;
  const walk = places.find((p) => p.id === "act-015")!;
  for (const word of ["카트", "카트 체험", "카트체험", "카트 레이싱"])
    assert.ok(matchesKeyword(kart, word), word);
  assert.ok(!matchesKeyword(walk, "카트 체험"));
  // 일반어뿐이면 소재 조건이 없는 것과 같다.
  assert.ok(matchesKeyword(walk, "체험"));
});

test("없는 소재는 일정을 바꾸거나 재조정하지 않고 알린다", async () => {
  const c = conversation();
  const a = await c.start({ budget: 1500000 });
  const update = apply(base(a), { add: [add("스카이다이빙", 2)] });
  assert.equal(update.needsPlanning, false);
  assert.equal(update.applied, false);
  assert.deepEqual(update.constraints!.wanted, []);
  assert.match(
    update.notices!.join(),
    /반영하지 못한 요청: 2일차 "스카이다이빙" 추가/,
  );
  // 함께 온 다른 요청은 그대로 반영한다.
  const both = apply(base(a), { add: [add("스카이다이빙"), add(null, 2)] });
  assert.equal(both.applied, true);
  assert.deepEqual(both.editDays, [2]);
});

test("후보보다 많이 요청하면 가능한 수까지만 요구하고 알린다", async () => {
  const a = await conversation().start({ budget: 1500000 });
  const update = apply(base(a), { add: [add("승마", 2, "activity", 3)] });
  assert.equal(
    update.constraints!.wanted.find((w) => w.keyword === "승마")!.count,
    1,
  );
  assert.match(update.notices!.join(), /"승마" 추가.*3곳 중 1곳/);
});

test("Mock도 여러 소재를 모두 넣고, 소재를 다른 종류에 붙이지 않는다", async () => {
  const read = (text: string) =>
    interpretLocally(text, { dayCount: 3, itinerary: [] }, 2).add;
  assert.deepEqual(
    read("카트와 승마 체험 추가").map((a) => a.keyword),
    ["카트", "승마"],
  );
  assert.deepEqual(
    read("카트랑 카페 추가").map((a) => [a.category, a.keyword]),
    [
      ["cafe", null],
      ["activity", "카트"],
    ],
  );
  const t = await conversation().start({
    budget: 1500000,
    notes: "카트와 승마 체험 추가",
  });
  valid(t);
  for (const word of ["카트", "승마"])
    assert.ok(
      visits(t).some((p) => matchesKeyword(p, word)),
      word,
    );
});

test("넣은 소재는 교체하거나 뒤의 조건과 충돌하면 더 요구하지 않는다", async () => {
  const c = conversation();
  const a = await c.start({ budget: 1500000, notes: "둘째 날 승마 추가" });
  valid(a);
  const horse = visits(a).find((p) => matchesKeyword(p, "승마"))!;
  const b = await c.chat("둘째 날을 실내로 바꿔줘");
  valid(b);
  assert.ok(!ids(b).includes(horse.id));
  assert.match(b.finalResponse, /전에 요청한 2일차 "승마"/);

  const d = conversation();
  const e = await d.start({ budget: 1500000, notes: "둘째 날 승마 추가" });
  const f = await d.replace(
    visits(e).find((p) => matchesKeyword(p, "승마"))!.id,
    "",
  );
  valid(f);
  assert.ok(!visits(f).some((p) => matchesKeyword(p, "승마")));
});

test("교체 소재도 지키고, 없으면 원래 장소를 유지하며 알린다", async () => {
  const c = conversation();
  const a = await c.start({ budget: 1500000, notes: "둘째 날 승마 추가" });
  const horse = visits(a).find((p) => matchesKeyword(p, "승마"))!;
  const b = await c.chat("승마 대신 카트로 바꿔줘");
  valid(b);
  assert.ok(!ids(b).includes(horse.id));
  assert.ok(b.itinerary[1].visits.some((v) => matchesKeyword(v.place, "카트")));

  const target = ids(a)[0];
  const none = apply(base(a), {
    replacePlaceIds: [target],
    replacement: {
      category: "activity",
      indoor: false,
      cheaper: false,
      keyword: "스카이다이빙",
    },
  });
  assert.equal(none.applied, false);
  assert.equal(none.needsPlanning, false);
  assert.ok(!none.constraints!.excluded.includes(target));
  assert.match(none.notices!.join(), /"스카이다이빙" 장소로 교체/);
});

// ---- 2. 버려진 값 ----
test("범위를 벗어난 해석 값은 버릴 때마다 알린다", async () => {
  const from = base(await conversation().start());
  const cases: [Partial<RequestPatch>, RegExp][] = [
    [{ indoorDays: [5] }, /5일차/],
    [{ rainDays: [0] }, /0일차/],
    [{ add: [add(null, 5, "cafe")] }, /5일차/],
    [{ add: [add(null, null, "hotel")] }, /숙소/],
    [{ avoidCategories: ["hotel"] }, /숙소/],
    [{ maxVisitsPerDay: 0 }, /하루 방문 수 0곳/],
    [{ keepPlaceIds: ["att-999"] }, /일정에 없는 장소/],
    [{ removePlaceIds: ["att-999"] }, /일정에 없는 장소/],
    [{ replacePlaceIds: ["att-999"] }, /일정에 없는 장소/],
  ];
  for (const [patch, message] of cases) {
    const update = apply(from, patch);
    const label = JSON.stringify(patch);
    assert.equal(update.notices!.length, 1, label);
    assert.match(update.notices![0], /^반영하지 못한 요청: /, label);
    assert.match(update.notices![0], message, label);
    assert.equal(update.applied, false, label);
    assert.equal(update.needsPlanning, false, label);
  }
  // 일부만 유효하면 유효한 값은 반영하고 나머지만 알린다.
  const partly = apply(from, { indoorDays: [2, 5] });
  assert.deepEqual(partly.constraints!.indoorDays, [2]);
  assert.equal(partly.applied, true);
  assert.equal(partly.notices!.length, 1);
});

test("반영한 것이 없으면 반영했다고 말하지 않는다", async () => {
  const c = conversation();
  const a = await c.start();
  for (const message of [
    "5일차를 실내로 바꿔줘",
    "비 예보가 있어. 다섯째 날은 실내로",
    "5일차 카페는 빼줘",
    "15일차에 카페 추가해줘",
    "음 글쎄요",
  ]) {
    const b = await c.chat(message);
    assert.deepEqual(ids(b), ids(a), message);
    assert.doesNotMatch(b.finalResponse, /요청을 반영해/, message);
    assert.match(b.finalResponse, /반영하지 못한 요청/, message);
  }
  const ok = await c.chat("2일차와 5일차를 실내로 바꿔줘");
  valid(ok);
  assert.match(ok.finalResponse, /요청을 반영해/);
  assert.match(ok.finalResponse, /5일차/);
  assert.ok(ok.itinerary[1].visits.every((v) => v.place.indoor));
  assert.deepEqual(ids(ok).slice(0, 3), ids(a).slice(0, 3));
});

// ---- 3. 불가능한 예산 ----
test("최소 비용은 실제로 만든 어떤 일정보다 크지 않다", async () => {
  const cases: Partial<Preferences>[] = [];
  for (const transportation of ["렌터카", "대중교통", "택시", "도보"] as const)
    for (const endDate of ["2027-01-15", "2027-01-17"])
      for (const people of [{}, { adults: 1 }, { adults: 5, children: 2 }])
        cases.push({ transportation, endDate, budget: 5000000, ...people });
  cases.push(
    { includeHotel: false },
    { includeTransport: false },
    { hotelBooked: true, hotelPaid: 300000, includeHotel: false },
    { hotelBooked: true, hotelPaid: 300000 },
    { transportBooked: true, transportPaid: 100000, etc: 50000 },
    { budget: 420000 },
  );
  let checked = 0;
  for (const over of cases) {
    const t = await conversation().start(over);
    const { total } = minimumBudget(t.preferences);
    if (t.isValid) {
      checked++;
      assert.ok(total <= t.budgetSummary.total, JSON.stringify(over));
    }
  }
  assert.ok(checked > cases.length / 2, String(checked));
  // 렌터카 195,000원 + 가장 저렴한 숙소 2박 120,000원
  assert.equal(minimumBudget(trip()).total, 315000);
  // 예약분을 예산에서 제외하면 비용으로 보지 않는다.
  assert.equal(
    minimumBudget(
      trip({ hotelBooked: true, hotelPaid: 900000, includeHotel: false }),
    ).total,
    195000,
  );
});

test("최소 비용을 넘는 예산만 바로 막고, 같은 금액이면 시도한다", async () => {
  const gated = await conversation().start({ budget: 314999 });
  assert.deepEqual(path(gated), ["parseRequest", "requestUserAdjustment"]);
  assert.equal(gated.isValid, false);
  assert.equal(gated.retryCount, 0);
  assert.match(gated.validationErrors.join(), /^예산 초과 1원/);
  assert.match(gated.finalResponse, /315,000원/);
  assert.doesNotMatch(gated.finalResponse, /재조정/);
  const tried = await conversation().start({ budget: 315000 });
  assert.ok(path(tried).includes("retrievePlaces"));
});

test("불가능한 예산으로 시작해도 예산을 올리면 처음부터 계획한다", async () => {
  const c = conversation();
  const failed = await c.start({ budget: 10000, notes: "둘째 날 카페 추가" });
  assert.equal(failed.itinerary.length, 0);
  // 조건을 나눠 고쳐도 앞의 변경을 잊지 않는다.
  const still = await c.chat("예산을 20만원으로");
  assert.equal(still.isValid, false);
  assert.equal(still.preferences.budget, 200000);
  const fixed = await c.chat("예산을 100만원으로 올려줘");
  valid(fixed);
  assert.equal(fixed.itinerary.length, days(fixed.preferences));
  assert.ok(fixed.itinerary.every((d) => d.visits.length >= 3));
  assert.ok(
    fixed.itinerary[1].visits.some((v) => v.place.category === "cafe"),
    "처음 메모의 조건도 이어진다",
  );
  assert.match(fixed.finalResponse, /일정을 만들었습니다/);
});

test("유효한 일정이 있으면 불가능한 예산 변경을 바로 거절하고 일정을 지킨다", async () => {
  const c = conversation();
  const a = await c.start();
  const b = await c.chat("예산을 5만원으로 줄여줘");
  assert.deepEqual(path(b), ["parseRequest", "requestUserAdjustment"]);
  assert.equal(b.restored, true);
  assert.deepEqual(b.itinerary, a.itinerary);
  assert.equal(b.preferences.budget, a.preferences.budget);
});

test("화면의 그래프 연결이 실제 그래프와 같다", async () => {
  const actual = (await graph.getGraphAsync()).edges
    .filter((e) => e.source !== "__start__" && e.target !== "__end__")
    .map((e) => `${e.source}>${e.target}`)
    .sort();
  for (const positions of [wide, narrow])
    assert.deepEqual(
      buildEdges([], positions)
        .map((e) => `${e.source}>${e.target}`)
        .sort(),
      actual,
    );
});

test("해석하지 못한 문장의 장소가 일정에 있으면 반영하지 못했다고 하지 않는다", () => {
  const visited = places.filter((p) =>
    ["성산일출봉", "비자림"].includes(p.name),
  );
  assert.equal(visited.length, 2);
  const settle = (request: string, ...texts: string[]) =>
    settleNamed(
      (texts.length ? texts : [request]).map((t) => "반영하지 못한 요청: " + t),
      visited,
      request,
    ).map((n) => n.replace("반영하지 못한 요청: ", ""));

  for (const text of [
    "성산일출봉에 가고 싶어요",
    "성산 일출봉이랑 비자림도 꼭 보고 싶습니다",
    "성산일출봉 넣어 주세요",
    // 실제 AI는 요청을 짧게 줄여 적을 수 있다.
    "성산일출봉 방문",
  ])
    assert.deepEqual(settle(text), [], text);
  const list = "성산일출봉, 비자림에 가고 싶어요";
  assert.deepEqual(settle(list, ...list.split(", ")), []);
  assert.deepEqual(settle("성산일출봉과 만장굴을 보고 싶어요"), [
    "만장굴 방문",
  ]);

  for (const text of [
    "만장굴에 가고 싶어요",
    "성산일출봉은 빼 주세요",
    "성산일출봉에 가고 싶지 않아요",
    "성산일출봉에 새벽에 가고 싶어요",
    "성산일출봉과 가나다라폭포를 보고 싶어요",
    "조용한 분위기",
  ])
    assert.deepEqual(settle(text), [text]);
  const without = "성산일출봉, 비자림은 빼 주세요";
  assert.deepEqual(
    settle(without, ...without.split(", ")),
    without.split(", "),
  );
});
