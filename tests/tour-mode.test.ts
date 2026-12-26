// 장소가 300곳인 실제 자료 모드. 자료는 임시 폴더에 만든 가짜이며 저장소에는 남지 않는다.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import "./temp-data";
import { categories, defaults, type Category, type Place, type Trip } from "@/types";

const home = process.cwd();
const dir = mkdtempSync(path.join(os.tmpdir(), "tour-mode-"));
const counts: Record<Category, number> = { attraction: 75, restaurant: 70, cafe: 45, activity: 35, indoor: 35, hotel: 40 };
/** 2027-01-15(금)~17(일) 여행에서 절반은 토요일에 쉰다. */
const fake: Place[] = categories.flatMap((category, c) =>
  Array.from({ length: counts[category] }, (_, i): Place => ({
    id: `tour-${c + 1}${String(i).padStart(3, "0")}`,
    name: `시험용 ${category} ${i}`,
    category,
    region: i % 2 ? "제주시" : "애월",
    description: "시험용 장소",
    tags: category === "restaurant" ? ["맛집 탐방", "흑돼지"] : [category === "cafe" ? "카페 투어" : "자연경관"],
    address: "제주특별자치도 제주시 시험로 1",
    latitude: 33.45 + (i % 7) / 100, longitude: 126.4 + (i % 11) / 100,
    adultPrice: 5000, childPrice: 3000, durationMinutes: 60,
    openTime: "09:00", closeTime: category === "restaurant" ? "02:00" : "18:00",
    indoor: !["attraction", "activity"].includes(category), parking: true, rainAvailable: true,
    source: "시험", isSample: false, checkedAt: "2026-12-26",
    pricingType: category === "hotel" ? "PER_ROOM_PER_NIGHT" : "PER_PERSON",
    basePrice: category === "hotel" ? 90000 : 5000, capacity: 4,
    ...(category !== "hotel" && i % 2 && { closedWeekdays: [6] }),
  })),
);
before(async () => {
  mkdirSync(path.join(dir, "src", "data"), { recursive: true });
  writeFileSync(path.join(dir, "src", "data", "tour-places.json"), JSON.stringify(fake));
  process.chdir(dir);
  process.env.PLACE_DATA = "tour";
  process.env.ENABLE_MOCK_MODE = "true";
  globalThis.fetch = async () => {
    throw new Error("네트워크 호출 금지");
  };
  // 자료는 모듈을 읽을 때 한 번만 읽으므로 그 뒤에는 임시 폴더가 필요 없다.
  await import("@/lib/rag/places");
  process.chdir(home);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
async function run(notes: string): Promise<Trip> {
  const { runTrip } = await import("@/lib/graph");
  return runTrip({
    input: { preferences: { ...defaults, startDate: "2027-01-15", endDate: "2027-01-17", notes } },
    sessionId: "s", threadId: crypto.randomUUID(), runId: crypto.randomUUID(), emit: () => {},
  });
}

test("Mock 일정은 휴무일을 피하고, 후보는 300곳에서도 제한된다", async () => {
  const { places } = await import("@/lib/rag");
  assert.equal(places.length, 300);
  const { describe } = await import("@/lib/tools");
  const t = await run("");
  assert.ok(t.isValid, t.finalResponse);
  const saturday = t.itinerary.find((d) => d.date === "2027-01-16")!;
  assert.ok(saturday.visits.length >= 3);
  assert.ok(saturday.visits.every((v) => !v.place.closedWeekdays));
  const groups = new Map<string, number>();
  for (const p of t.context) groups.set(p.category + p.indoor, (groups.get(p.category + p.indoor) ?? 0) + 1);
  assert.ok([...groups.values()].every((n) => n <= 12), JSON.stringify([...groups]));
  const size = JSON.stringify(t.context.map((p) => describe(p, t.preferences))).length;
  assert.ok(t.context.length <= 84 && size < 20000, `${t.context.length}곳 ${size}자`);
});

test("흔한 소재를 요청해도 후보는 소재 몫만큼만 늘고, 쉬는 곳은 절반을 넘지 않는다", async () => {
  const { rankPlaces } = await import("@/lib/graph/nodes");
  const { noConstraints } = await import("@/lib/graph/state");
  const food = fake.filter((p) => p.category === "restaurant");
  const state = {
    needsPlanning: true, locks: [], strategy: null, draft: [], hotel: null, context: [], replacements: [],
    preferences: { ...defaults, startDate: "2027-01-15", endDate: "2027-01-17" },
    constraints: { ...noConstraints, wanted: [{ category: "restaurant", day: null, keyword: "흑돼지", count: 1 }] },
    search: { hits: food.map((place) => ({ place, score: 1, similarity: 1, text: "" })) },
  } as unknown as Parameters<typeof rankPlaces>[0];
  const context = (await rankPlaces(state)).update.context!;
  assert.ok(context.length >= 12 && context.length <= 24, String(context.length));
  assert.ok(context.filter((p) => p.closedWeekdays).length <= context.length / 2);
});
