// engine.ts 단위 테스트: LLM 없이 일정·예산·검증 규칙만 결정적으로 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  budget,
  distance,
  open,
  price,
  schedule,
  travel,
  validate,
} from "../src/lib/engine";
import type { Draft, Preferences } from "../src/types";
import { family, place } from "./helpers";

const hotel = place("h1", {
  category: "hotel",
  pricingType: "PER_ROOM_PER_NIGHT",
  basePrice: 90000,
  capacity: 2,
  openTime: "00:00",
  closeTime: "23:59",
});
const spots = [
  place("a1"),
  place("a2", { category: "restaurant" }),
  place("a3", { category: "activity", indoor: true }),
];
const context = [...spots, hotel];
const draft: Draft[] = spots.map((s, i) => ({
  day: i + 1,
  visits: [{ placeId: s.id, reason: "r" }],
}));

/** 일정 생성 → 예산 → 검증을 그래프 노드와 같은 순서로 실행한다. */
function run(p: Preferences, d: Draft[] = draft) {
  const { itinerary, errors } = schedule(p, d, context, hotel);
  const summary = budget(p, itinerary, hotel);
  return {
    itinerary,
    errors,
    summary,
    check: validate(p, itinerary, summary, context, [], hotel),
  };
}
const has = (list: string[], part: string) =>
  assert.ok(
    list.some((e) => e.includes(part)),
    `'${part}' 오류가 없음: ${JSON.stringify(list)}`,
  );

test("거리·이동시간: 수단별 추정치", () => {
  const a = { latitude: 33, longitude: 126 };
  const b = { latitude: 34, longitude: 126 };
  assert.ok(Math.abs(distance(a, b) - 111.19) < 0.1);
  assert.equal(distance(a, a), 0);
  assert.equal(travel(a, a, "렌터카"), 5);
  assert.equal(travel(a, a, "택시"), 5);
  assert.equal(travel(a, a, "대중교통"), 15);
  assert.equal(travel(a, a, "도보"), 0);
  assert.ok(travel(a, b, "도보") > travel(a, b, "대중교통"));
});

test("영업시간: 개장 전·폐장 후·체류 부족은 거절", () => {
  const a = place("x");
  assert.equal(open(a, "09:00", "10:00"), true);
  assert.equal(open(a, "08:59", "10:00"), false);
  assert.equal(open(a, "19:30", "20:30"), false);
  assert.equal(open(a, "10:00", "10:30"), false);
});

test("요금 방식 5종", () => {
  const p = family();
  assert.equal(price(place("f", { pricingType: "FREE" }), p), 0);
  assert.equal(price(place("p"), p), 25000);
  assert.equal(price(hotel, p), 2 * 90000 * 2);
  const group = { basePrice: 30000, capacity: 2 };
  assert.equal(
    price(place("g", { pricingType: "PER_GROUP", ...group }), p),
    60000,
  );
  assert.equal(
    price(place("v", { pricingType: "PER_VEHICLE_PER_DAY", ...group }), p),
    180000,
  );
});

test("TC01 2박3일 정상 일정", () => {
  const r = run(family());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.check, []);
  assert.deepEqual(
    r.itinerary.map((d) => d.date),
    ["2027-01-15", "2027-01-16", "2027-01-17"],
  );
  // 첫날은 10:00 도착 이후 이동시간을 더해 시작한다.
  assert.equal(r.itinerary[0].visits[0].arrival, "10:05");
});

test("예산 합산: 숙소·렌터카·식비·체험 분류", () => {
  const { summary } = run(family());
  assert.equal(summary.accommodation, 360000);
  assert.equal(summary.transportation, 195000);
  assert.equal(summary.attraction, 25000);
  assert.equal(summary.food, 25000);
  assert.equal(summary.activity, 25000);
  assert.equal(summary.total, 630000);
  assert.equal(summary.remaining, 170000);
});

test("예산: 기결제·예산 제외 항목", () => {
  const { summary } = run(
    family({ hotelBooked: true, hotelPaid: 200000, includeHotel: false }),
  );
  assert.equal(summary.paid, 200000);
  assert.equal(summary.gross - summary.total, 200000);
  assert.equal(summary.outstanding, summary.gross - 200000);
});

test("TC04/TC05 예산 초과와 달성 불가 예산은 오류", () => {
  has(run(family({ budget: 600000 })).check, "예산 초과 30000원");
  has(run(family({ budget: 10000 })).check, "예산 초과");
});

test("TC16 고정(기결제) 비용만으로 예산 초과", () => {
  const r = run(
    family({ hotelBooked: true, hotelPaid: 900000 }),
    draft.map((d) => ({ ...d, visits: [] })),
  );
  has(r.check, "예산 초과");
});

test("TC10 검색 근거에 없는 ID는 일정에서 차단", () => {
  const r = run(family(), [
    { day: 1, visits: [{ placeId: "fake", reason: "환각" }] },
    ...draft.slice(1),
  ]);
  has(r.errors, "검색 외 장소 차단 fake");
  assert.equal(r.itinerary[0].visits.length, 0);
  has(r.check, "1일차 방문지 없음");
});

test("호텔 ID는 방문지로 배치할 수 없다", () => {
  const r = run(family(), [
    { day: 1, visits: [{ placeId: "h1", reason: "r" }] },
    ...draft.slice(1),
  ]);
  has(r.errors, "검색 외 장소 차단 h1");
});

test("중복 방문·기간 불일치·숙소 누락", () => {
  const dup = draft.map((d) => ({
    ...d,
    visits: [{ placeId: "a1", reason: "r" }],
  }));
  has(run(family(), dup).check, "중복 방문");
  has(run(family(), draft.slice(0, 2)).check, "여행 기간 불일치");
  const p = family();
  const { itinerary } = schedule(p, draft, context);
  has(validate(p, itinerary, budget(p, itinerary), context, []), "숙소 누락");
});

test("TC07 고정 장소: 누락·날짜 이동 감지", () => {
  const p = family();
  const before = run(p);
  const same = validate(
    p,
    before.itinerary,
    before.summary,
    context,
    ["a1"],
    hotel,
    before.itinerary,
  );
  assert.deepEqual(same, []);
  const moved = run(p, [
    { day: 1, visits: [{ placeId: "a2", reason: "r" }] },
    { day: 2, visits: [{ placeId: "a1", reason: "r" }] },
    draft[2],
  ]);
  has(
    validate(
      p,
      moved.itinerary,
      moved.summary,
      context,
      ["a1"],
      hotel,
      before.itinerary,
    ),
    "고정 장소",
  );
});

test("종료 시간·출발 여유 위반", () => {
  has(run(family({ dayEnd: "10:30" })).check, "종료 시간 초과");
  has(run(family({ departure: "10:30" })).check, "출발 전 여유 시간 부족");
});

test("미확인 출발 위치는 추정 사실을 알린다", () => {
  const r = run(family({ startLocation: "없는 곳" }));
  has(r.errors, "위치 미확인");
});

test("TC25 재조정 전후 예산 비교", () => {
  const before = run(family());
  const free = place("free", { pricingType: "FREE" });
  const p = family();
  const { itinerary } = schedule(
    p,
    [draft[0], draft[1], { day: 3, visits: [{ placeId: "free", reason: "" }] }],
    [...context, free],
    hotel,
  );
  const after = budget(p, itinerary, hotel);
  assert.equal(before.summary.total - after.total, 25000);
});
