import test from "node:test";
import assert from "node:assert/strict";
import { categories, defaults } from "@/types";
import { places } from "@/lib/rag";
import { placeSchema } from "@/lib/rag/places";
import data from "@/data/jeju-places.json";

test("장소 100건이 카테고리 배분과 스키마를 만족한다", () => {
  assert.equal(data.length, 100);
  assert.equal(places.length, 100);
  const counts = categories.map((c) => places.filter((p) => p.category === c).length);
  assert.deepEqual(counts, [30, 20, 15, 15, 10, 10]);
  assert.equal(new Set(places.map((p) => p.id)).size, 100);
  assert.equal(new Set(places.map((p) => p.name)).size, 100);
  for (const p of data) assert.ok(placeSchema.safeParse(p).success, p.id);
  assert.ok(defaults.destination);
});

test("스키마는 모르는 필드와 잘못된 좌표를 거부한다", () => {
  assert.ok(!placeSchema.safeParse({ ...data[0], latitude: 37.5 }).success);
  assert.ok(!placeSchema.safeParse({ ...data[0], extra: 1 }).success);
  assert.ok(!placeSchema.safeParse({ ...data[0], openTime: "25:00" }).success);
});

test("미검증 정보는 예시로 표시하고 확인일을 적지 않는다", () => {
  for (const p of places) {
    assert.equal(p.isSample, true, p.id);
    assert.match(p.source, /예시/);
    assert.doesNotMatch(p.source, /20\d\d/);
    // 가상 항목은 이름과 출처 양쪽에서 구분한다.
    assert.equal(p.name.startsWith("[가상]"), p.source.includes("가상 장소"), p.id);
    if (p.pricingType === "FREE")
      assert.equal(p.adultPrice + p.childPrice + p.basePrice, 0, p.id);
    if (p.category === "hotel") assert.equal(p.pricingType, "PER_ROOM_PER_NIGHT");
  }
});

test("카트, 우천 실내 가족 체험, 무료·저비용 실내외가 있다", () => {
  assert.ok(places.filter((p) => p.tags.includes("카트")).length >= 2);
  const rainy = places.filter(
    (p) => p.indoor && p.rainAvailable && p.tags.includes("가족") && p.tags.includes("체험"),
  );
  assert.ok(rainy.length >= 5);
  for (const indoor of [true, false]) {
    const cheap = places.filter((p) => p.indoor === indoor && p.category !== "hotel");
    assert.ok(cheap.some((p) => p.pricingType === "FREE"));
    assert.ok(cheap.some((p) => p.adultPrice > 0 && p.adultPrice <= 5000));
  }
});
