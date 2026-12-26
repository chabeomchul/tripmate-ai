// 정기 휴무와 자정을 넘기는 영업시간
import test from "node:test";
import assert from "node:assert/strict";
import { budget, closedOn, dateOf, open, schedule, validate } from "@/lib/engine";
import { availableOn, closedDaysOf, daysOfError } from "@/lib/graph/rules";
import { fitsDay } from "@/lib/graph/planner";
import { noConstraints } from "@/lib/graph/state";
import { family, place } from "../../../../tests/helpers";

// 2027-01-15는 금요일이다.
const p = family({ hotelBooked: true });
const plan = (list: ReturnType<typeof place>[]) =>
  schedule(p, list.map(({ id }, i) => ({ day: i + 1, visits: [{ placeId: id, reason: "" }] })), list).itinerary;
const errors = (list: ReturnType<typeof place>[]) => {
  const days = plan(list);
  return validate(p, days, budget(p, days), list, []);
};

test("휴무 요일의 방문은 검증에서 걸리고 다른 날은 괜찮다", () => {
  assert.deepEqual([1, 2, 3].map((d) => dateOf(p, d)), ["2027-01-15", "2027-01-16", "2027-01-17"]);
  const saturday = place("sat", { closedWeekdays: [6] });
  assert.equal(closedOn(saturday, "2027-01-16"), true);
  assert.equal(closedOn(place("x"), "2027-01-16"), false);
  assert.deepEqual(closedDaysOf(saturday, p), [2]);
  assert.equal(availableOn(saturday, 2, noConstraints, p), false);
  assert.equal(availableOn(saturday, 1, noConstraints, p), true);
  const wrong = [place("a"), saturday, place("b")];
  assert.deepEqual(errors(wrong), ["휴무일 방문 장소 sat"]);
  assert.deepEqual(daysOfError("휴무일 방문 장소 sat", plan(wrong)), [2]);
  assert.equal(fitsDay(p, plan(wrong)[1]), false);
  assert.deepEqual(errors([saturday, place("a"), place("b")]), []);
});

test("자정을 넘겨 닫는 곳은 밤까지 열려 있다", () => {
  const bar = place("bar", { openTime: "18:00", closeTime: "02:00" });
  assert.equal(open(bar, "20:00", "21:00"), true);
  assert.equal(open(bar, "23:30", "24:30"), true);
  assert.equal(open(bar, "17:00", "18:00"), false);
  assert.equal(open({ ...bar, closeTime: "00:00" }, "22:30", "23:30"), true);
  assert.equal(open({ ...bar, closeTime: "00:00" }, "23:30", "24:30"), false);
  assert.equal(open(place("day"), "19:30", "20:30"), false, "같은 날 닫는 곳은 그대로");
  // 마지막 음식점을 저녁으로 늦추는 계산도 자정을 넘긴 마감을 안다.
  const lunch = place("lunch", { category: "restaurant" });
  const late = place("late", { category: "restaurant", openTime: "11:00", closeTime: "01:00" });
  const [day] = schedule(p, [{ day: 1, visits: [lunch, late].map(({ id }) => ({ placeId: id, reason: "" })) }], [lunch, late]).itinerary;
  assert.equal(day.visits[1].arrival, "17:30");
});
