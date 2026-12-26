import type { Category, Day, Place, Preferences } from "@/types";
import { price } from "@/lib/engine";
import type { Constraints, Replacement, State } from "./state";

/** 장소 한 곳이 해당 일차의 사용자 조건을 만족하는지 확인한다. */
export function allowedOn(place: Place, day: number, c: Constraints) {
  return (
    place.category !== "hotel" &&
    !c.excluded.includes(place.id) &&
    !c.avoidCategories.includes(place.category) &&
    (!c.indoorDays.includes(day) || place.indoor) &&
    (!c.rainDays.includes(day) || place.rainAvailable)
  );
}
/** 관심사를 채우려면 여행 중 한 곳은 있어야 하는 종류 */
export function interestCategories(p: Preferences): Category[] {
  return [
    ...(p.interests.includes("카페 투어") ? (["cafe"] as const) : []),
    ...(p.interests.includes("액티비티") || p.interests.includes("가족여행")
      ? (["activity"] as const)
      : []),
  ];
}
/** 직접 고른 관심사가 일정에 한 곳도 없으면 빠진 이유를 설명한다. */
export function missingInterests(
  state: Pick<
    State,
    | "preferences"
    | "constraints"
    | "itinerary"
    | "context"
    | "budget"
    | "committed"
  >,
): string[] {
  const {
    preferences: p,
    constraints: c,
    itinerary,
    context,
    committed,
  } = state;
  const has = (days: Day[], category: Category) =>
    days.flatMap((d) => d.visits).filter((v) => v.place.category === category);
  const remaining = state.budget?.remaining ?? 0;
  const won = (n: number) => n.toLocaleString("ko-KR") + "원";
  return (
    [
      ["액티비티", "activity"],
      ["카페 투어", "cafe"],
    ] as const
  ).flatMap(([interest, category]) => {
    if (
      !p.interests.includes(interest) ||
      c.avoidCategories.includes(category) ||
      has(itinerary, category).length
    )
      return [];
    // 원래 없었거나 사용자가 직접 뺀 경우는 이미 아는 사실이므로 다시 알리지 않는다.
    if (
      committed &&
      has(committed.itinerary, category).every((v) =>
        c.excluded.includes(v.place.id),
      )
    )
      return [];
    const costs = context
      .filter(
        (place) =>
          place.category === category &&
          itinerary.some((d) => allowedOn(place, d.day, c)),
      )
      .map((place) => price(place, p));
    const cheapest = Math.min(...costs);
    const reason = !costs.length
      ? "조건에 맞는 검색 결과가 없습니다."
      : cheapest > remaining
        ? `가장 저렴한 후보도 ${won(cheapest)}이라 남는 예산 ${won(remaining)}을 넘습니다.`
        : "예산은 남지만 이동 시간이나 다른 조건에 맞춰 배치하지 못했습니다.";
    return [`관심사 "${interest}" 장소를 넣지 못했습니다. ${reason}`];
  });
}
export function matchesReplacement(place: Place, cost: number, r: Replacement) {
  return (
    place.category === r.category &&
    (!r.indoor || place.indoor) &&
    (r.maxCost === null || cost <= r.maxCost)
  );
}
/** 시간·예산 검증(engine) 외에 대화로 받은 조건을 검증한다. */
export function validateConstraints(
  state: Pick<
    State,
    | "constraints"
    | "locks"
    | "replacements"
    | "itinerary"
    | "editDays"
    | "committed"
  >,
): string[] {
  const { constraints: c, itinerary, locks, replacements, committed } = state;
  const errors: string[] = [];
  const labels: Record<Category, string> = {
    attraction: "관광지",
    restaurant: "음식점",
    cafe: "카페",
    activity: "체험",
    indoor: "실내 명소",
    hotel: "숙소",
  };
  for (const { day, visits } of itinerary) {
    if (c.maxVisitsPerDay !== null && visits.length > c.maxVisitsPerDay)
      errors.push(`${day}일차 방문 수 초과 (최대 ${c.maxVisitsPerDay}곳)`);
    for (const { place } of visits) {
      // 사용자가 고정한 장소는 날씨·종류 조건보다 우선한다.
      if (locks.includes(place.id) || allowedOn(place, day, c)) continue;
      errors.push(`${day}일차 조건(실내·우천·제외) 위반 ${place.name}`);
    }
  }
  for (const w of c.wanted) {
    const count = itinerary
      .filter((d) => w.day === null || d.day === w.day)
      .flatMap((d) => d.visits)
      .filter((v) => v.place.category === w.category).length;
    if (count < w.count)
      errors.push(
        `${w.day ? w.day + "일차 " : ""}요청 장소 부족 ${labels[w.category]} ${count}/${w.count}곳`,
      );
  }
  const before = (n: number) =>
    committed?.itinerary.find((d) => d.day === n)?.visits ?? [];
  for (const r of replacements) {
    const old = new Set(before(r.day).map((v) => v.place.id));
    const added = itinerary
      .find((d) => d.day === r.day)
      ?.visits.some(
        (v) => !old.has(v.place.id) && matchesReplacement(v.place, v.cost, r),
      );
    if (!added)
      errors.push(`${r.day}일차 교체 장소 부족 ${labels[r.category]}`);
  }
  if (committed)
    for (const d of itinerary) {
      if (state.editDays.includes(d.day)) continue;
      const ids = d.visits.map((v) => v.place.id).join();
      const expected = before(d.day)
        .map((v) => v.place.id)
        .filter((id) => !c.excluded.includes(id))
        .join();
      if (ids !== expected) errors.push(`${d.day}일차 요청 외 일정 변경`);
    }
  return errors;
}
/** "2일차 …" 형식의 오류 또는 장소 이름으로 문제가 생긴 일차를 찾는다. */
export function daysOfError(error: string, itinerary: Day[]): number[] {
  const m = error.match(/^(\d+)일차/);
  if (m) return [Number(m[1])];
  if (error.startsWith("출발 전 여유")) return [itinerary.length];
  return itinerary
    .filter((d) =>
      d.visits.some(
        (v) => error.endsWith(v.place.name) || error.endsWith(v.place.id),
      ),
    )
    .map((d) => d.day);
}
