import {
  days,
  type Category,
  type Day,
  type Draft,
  type Place,
  type Preferences,
} from "@/types";
import { budget, closedOn, open, price, schedule } from "@/lib/engine";
import { places } from "@/lib/rag";
import {
  availableOn,
  interestCategories,
  matchesReplacement,
  matchesWanted,
} from "./rules";
import {
  dayNumbers,
  type Constraints,
  type Replacement,
  type State,
  type Strategy,
} from "./state";

export const styleTargets = { 여유롭게: 3, 보통: 5, 알차게: 6 } as const;
type Group = "sight" | "activity" | "restaurant" | "cafe";
const groups: Record<Group, Category[]> = {
  sight: ["attraction", "indoor"],
  activity: ["activity"],
  restaurant: ["restaurant"],
  cafe: ["cafe"],
};
const groupOf = (c: Category): Group =>
  c === "restaurant" || c === "cafe" || c === "activity" ? c : "sight";
const minutes = (s: string) =>
  Number(s.split(":")[0]) * 60 + Number(s.split(":")[1]);

/** 하루 일정이 영업시간, 휴무일, 하루 종료, 마지막 날 공항 시각을 지키는지 확인한다. */
export function fitsDay(p: Preferences, d: Day) {
  const end = minutes(d.endArrival);
  return (
    end <= minutes(p.dayEnd) &&
    (d.day !== days(p) || end <= minutes(p.departure) - p.buffer) &&
    d.visits.every(
      (v) =>
        open(v.place, v.arrival, v.departure) && !closedOn(v.place, d.date),
    )
  );
}
export type PlanInput = {
  preferences: Preferences;
  constraints: Constraints;
  locks: string[];
  replacements: Replacement[];
  context: Place[];
  scores: Map<string, number>;
  draft: Draft[];
  hotel: Place | null;
  editDays: number[];
  targets: Record<number, number>;
  strategy: Strategy | null;
  /** 일부 날만 바꾸는 요청이면 여행 전체에 영향을 주는 숙소를 바꾸지 않는다. */
  keepHotel: boolean;
  /** 이번 요청 전 일정에 있던 장소. 교체 결과가 새 장소인지 판단할 때 쓴다. */
  previousIds: Set<string>;
};
export function planInput(state: State): PlanInput {
  const top = Math.max(...state.search.hits.map((h) => h.score), 0.0001);
  return {
    ...state,
    keepHotel: state.partial,
    scores: new Map(
      state.search.hits.map((h) => [h.place.id, Math.max(0, h.score) / top]),
    ),
    previousIds: new Set(
      state.committed?.itinerary.flatMap((d) =>
        d.visits.map((v) => v.place.id),
      ),
    ),
  };
}

/**
 * Mock 전용 결정적 플래너. 같은 입력이면 항상 같은 일정을 만든다.
 * 후보를 모든 위치에 넣어 보고, 실제 시간표 계산 결과가 가장 좋은 자리를 고른다.
 */
export function planLocally(input: PlanInput): {
  draft: Draft[];
  hotel: Place | null;
} {
  const { preferences: p, constraints: c, context, strategy, locks } = input;
  const byId = new Map(context.map((place) => [place.id, place]));
  const frugal = c.lowCost || !!strategy?.preferFree;
  const blocked = new Set(
    (strategy?.exclude ?? []).filter((id) => !locks.includes(id)),
  );
  const plan = new Map<number, Draft["visits"]>(
    dayNumbers(p).map((day) => [
      day,
      [...(input.draft.find((d) => d.day === day)?.visits ?? [])],
    ]),
  );
  let hotel = pickHotel();
  const editable = dayNumbers(p).filter((d) => input.editDays.includes(d));

  function pickHotel() {
    if (p.hotelBooked || days(p) === 1) return null;
    if (input.hotel) return input.hotel;
    const hotels = context
      .filter((place) => place.category === "hotel")
      .sort((a, b) => price(a, p) - price(b, p));
    // 첫 시도에서는 예산의 35% 안에서 검색 점수가 가장 높은 숙소를 고른다.
    const affordable = hotels
      .filter((h) => price(h, p) <= p.budget * 0.35)
      .sort((a, b) => score(b) - score(a));
    return (frugal ? hotels[0] : (affordable[0] ?? hotels[0])) ?? null;
  }
  function score(place: Place) {
    const cost = price(place, p) / p.budget;
    return (input.scores.get(place.id) ?? 0.3) - cost * (frugal ? 12 : 2);
  }
  function simulate(day: number, visits: Draft["visits"]) {
    return schedule(p, [{ day, visits }], context, hotel ?? undefined, places)
      .itinerary[0];
  }
  function fits(day: number, visits: Draft["visits"]) {
    return fitsDay(p, simulate(day, visits));
  }
  /** 이동·대기 시간이 짧고 식사 시간이 자연스러울수록 높은 점수를 준다. */
  function dayScore(day: Day) {
    let total = -day.endTravelMinutes / 25;
    let last = Math.max(
      minutes(p.dayStart),
      day.day === 1 ? minutes(p.arrival) : 0,
    );
    const meals = day.visits.filter((v) => v.place.category === "restaurant");
    day.visits.forEach((v, i) => {
      const at = minutes(v.arrival);
      total += score(v.place) - v.travelMinutes / 25;
      total -= Math.max(0, at - last - v.travelMinutes) / 60;
      if (v.place.category === "restaurant") {
        // 두 곳 이상이면 마지막은 저녁이다. 점심 두 번이 되는 순서를 고르지 않는다.
        const isDinner = meals.length > 1 && v === meals.at(-1);
        const offset = Math.min(
          isDinner ? Infinity : Math.abs(at - 735),
          Math.abs(at - 1080),
        );
        total -= Math.max(0, offset - 60) / 60;
      }
      const previous = day.visits[i - 1]?.place.category;
      if (
        previous === v.place.category &&
        ["restaurant", "cafe"].includes(previous)
      )
        total -= 2;
      last = minutes(v.departure);
    });
    return total;
  }
  function used() {
    return new Set([...plan.values()].flat().map((v) => v.placeId));
  }
  function candidates(day: number, accept: (place: Place) => boolean) {
    const taken = used();
    return context.filter(
      (place) =>
        !taken.has(place.id) &&
        !blocked.has(place.id) &&
        availableOn(place, day, c, p) &&
        accept(place),
    );
  }
  function reason(place: Place) {
    const facts = [
      place.pricingType === "FREE" ? "무료" : "",
      place.indoor ? "실내" : "",
      ...place.tags.slice(0, 2),
    ].filter(Boolean);
    return `${place.region} ${[...new Set(facts)].join("·")} 조건으로 검색된 장소`;
  }
  /** 가능한 모든 자리 중 최선에 넣는다. at이 있으면 그 자리만 사용한다. */
  function insertBest(
    day: number,
    accept: (place: Place) => boolean,
    at?: number,
  ) {
    const visits = plan.get(day)!;
    let best: { value: number; visits: Draft["visits"] } | null = null;
    for (const place of candidates(day, accept)) {
      const slots =
        at === undefined ? visits.map((_, i) => i).concat(visits.length) : [at];
      for (const slot of slots) {
        const next = visits.toSpliced(slot, 0, {
          placeId: place.id,
          reason: reason(place),
        });
        const result = simulate(day, next);
        if (!fitsDay(p, result)) continue;
        const value = dayScore(result);
        if (!best || value > best.value) best = { value, visits: next };
      }
    }
    if (best) plan.set(day, best.visits);
    return !!best;
  }
  function isWanted(place: Place, day: number) {
    return c.wanted.some(
      (w) => matchesWanted(place, w) && (w.day === null || w.day === day),
    );
  }
  /** 이 장소가 채우고 있는 요청 소재. 다른 장소로 바꿔도 같은 소재여야 한다. */
  function themes(place: Place, day: number) {
    return c.wanted.filter(
      (w) =>
        w.keyword &&
        matchesWanted(place, w) &&
        (w.day === null || w.day === day),
    );
  }
  /** 이번에 교체로 새로 들어온 장소인지 확인한다. 빼거나 조건에 안 맞는 곳으로 바꾸면 교체가 실패한다. */
  function isReplacement(place: Place, day: number) {
    return (
      !input.previousIds.has(place.id) &&
      input.replacements.some(
        (r) => r.day === day && matchesReplacement(place, price(place, p), r),
      )
    );
  }
  /** 요청한 종류이거나, 관심사를 채우는 마지막 한 곳이면 다른 종류로 바꾸지 않는다. */
  function isKept(place: Place, day: number) {
    return (
      isWanted(place, day) ||
      isReplacement(place, day) ||
      (interestCategories(p).includes(place.category) &&
        [...plan.values()]
          .flat()
          .filter((v) => byId.get(v.placeId)?.category === place.category)
          .length === 1)
    );
  }
  /** 고정·요청 장소를 피해서 빼도 손해가 가장 적은 방문지를 뺀다. */
  function dropOne(day: number, value: (place: Place) => number) {
    const visits = plan.get(day)!;
    const removable = visits
      .filter((v) => !locks.includes(v.placeId) && byId.has(v.placeId))
      .map((v) => byId.get(v.placeId)!)
      .sort(
        (a, b) =>
          themes(a, day).length - themes(b, day).length ||
          Number(isKept(a, day)) - Number(isKept(b, day)) ||
          value(a) - value(b),
      );
    // 하나만 빼서 시간이 맞는 장소가 있으면 우선한다.
    const target =
      removable.find((r) =>
        fits(
          day,
          visits.filter((v) => v.placeId !== r.id),
        ),
      ) ?? removable[0];
    if (!target) return false;
    plan.set(
      day,
      visits.filter((v) => v.placeId !== target.id),
    );
    return true;
  }
  const keepValue = (place: Place) =>
    score(place) + (place.category === "restaurant" ? 0.5 : 0);
  function trim(day: number) {
    const limit = Math.min(
      c.maxVisitsPerDay ?? Infinity,
      input.targets[day] ?? Infinity,
    );
    while (
      (plan.get(day)!.length > limit || !fits(day, plan.get(day)!)) &&
      dropOne(day, keepValue)
    );
  }

  // 1. 변경 가능한 날에서 조건을 어긴 장소를 제거한다. 제거한 수만큼 뒤에서 채운다.
  const goals = new Map<number, number>();
  const removedGroups = new Map<number, Group[]>();
  for (const day of editable) {
    const visits = plan.get(day)!;
    const kept = visits.filter((v) => {
      const place = byId.get(v.placeId);
      return (
        locks.includes(v.placeId) ||
        input.replacements.some((r) => r.placeId === v.placeId) ||
        (place && !blocked.has(place.id) && availableOn(place, day, c, p))
      );
    });
    plan.set(day, kept);
    removedGroups.set(
      day,
      visits
        .filter((v) => !kept.includes(v) && byId.has(v.placeId))
        .map((v) => groupOf(byId.get(v.placeId)!.category)),
    );
    goals.set(
      day,
      Math.min(
        input.targets[day] ?? Math.max(1, visits.length),
        c.maxVisitsPerDay ?? Infinity,
      ),
    );
  }
  // 2. 지정한 장소를 같은 자리에서 교체한다. 자리가 안 맞으면 그날의 다른 자리를 찾는다.
  for (const r of input.replacements) {
    const visits = plan.get(r.day)!;
    const index = visits.findIndex((v) => v.placeId === r.placeId);
    const accept = (place: Place) =>
      matchesReplacement(place, price(place, p), r);
    // 재시도에서는 이미 교체된 장소가 있으면 다시 바꾸지 않는다.
    if (
      index < 0 &&
      visits.some((v) => {
        const place = byId.get(v.placeId);
        return place && !input.previousIds.has(place.id) && accept(place);
      })
    )
      continue;
    plan.set(
      r.day,
      visits.filter((v) => v.placeId !== r.placeId),
    );
    if (index < 0 || !insertBest(r.day, accept, index))
      insertBest(r.day, accept);
  }
  // 3. 첫 계획에서는 빈 날부터 채우므로 정리는 기존 일정이 있을 때만 의미가 있다.
  editable.forEach(trim);
  // 4. 사용자가 추가를 요청한 종류를 먼저 배치한다. 소재가 있는 요청이 종류 전체 수도 채운다.
  for (const w of [...c.wanted].sort(
    (a, b) => Number(!a.keyword) - Number(!b.keyword),
  )) {
    const inScope =
      w.day === null ? editable : editable.filter((d) => d === w.day);
    const count = () =>
      dayNumbers(p)
        .filter((d) => w.day === null || d === w.day)
        .flatMap((d) => plan.get(d)!)
        .filter((v) => {
          const place = byId.get(v.placeId);
          return place && matchesWanted(place, w);
        }).length;
    const accept = (place: Place) => matchesWanted(place, w);
    for (let turn = 0; count() < w.count && turn < w.count * 7; turn++) {
      const day = [...inScope].sort(
        (a, b) => plan.get(a)!.length - plan.get(b)!.length,
      )[turn % Math.max(1, inScope.length)];
      if (day === undefined) break;
      const saved = plan.get(day)!;
      const full = () =>
        plan.get(day)!.length >= (c.maxVisitsPerDay ?? Infinity);
      // 자리가 없으면 덜 중요한 장소를 하나씩 빼 보고, 그래도 안 되면 되돌린다.
      while (full() || !insertBest(day, accept)) {
        const droppable = plan
          .get(day)!
          .some(
            (v) =>
              !locks.includes(v.placeId) &&
              !isWanted(byId.get(v.placeId)!, day),
          );
        if (!droppable || !dropOne(day, keepValue)) {
          plan.set(day, saved);
          break;
        }
      }
      goals.set(day, Math.max(goals.get(day) ?? 0, plan.get(day)!.length));
    }
  }
  // 5. 목표 방문 수까지 관광, 식사, 카페를 균형 있게 채운다.
  const likesActivity = interestCategories(p).includes("activity");
  const count = (day: number, group: Group) =>
    plan.get(day)!.filter((v) => {
      const place = byId.get(v.placeId);
      return place && groupOf(place.category) === group;
    }).length;
  const activities = () =>
    dayNumbers(p).reduce((n, d) => n + count(d, "activity"), 0);
  for (const day of editable) {
    const goal = goals.get(day)!;
    const removed = removedGroups.get(day)!;
    const failed = new Set<Group>();
    while (plan.get(day)!.length < goal && failed.size < 4) {
      const wish: Group[] = [
        ...removed.splice(0, 1),
        ...(count(day, "sight") + count(day, "activity")
          ? []
          : ["sight" as const]),
        ...(count(day, "restaurant") ? [] : ["restaurant" as const]),
        ...(likesActivity && !activities() ? ["activity" as const] : []),
        ...(goal >= 5 && count(day, "restaurant") < 2
          ? ["restaurant" as const]
          : []),
        ...(p.interests.includes("카페 투어") && !count(day, "cafe")
          ? ["cafe" as const]
          : []),
        "sight",
        "cafe",
      ];
      // 하루 음식점은 두 곳, 카페는 한 곳까지만 자동으로 넣는다.
      const next = wish.find(
        (g) => !failed.has(g) && !(g === "cafe" && count(day, "cafe") >= 1),
      );
      if (!next) break;
      if (!insertBest(day, (place) => groups[next].includes(place.category)))
        failed.add(next);
    }
  }
  if (frugal) saveMoney();
  return {
    draft: [...plan].map(([day, visits]) => ({ day, visits })),
    hotel,
  };

  /** 이동 증가를 감안해 절약 효과가 큰 교체부터 적용해 바꾸는 타일 수를 줄인다. */
  function saveMoney() {
    const summary = () =>
      budget(
        p,
        dayNumbers(p).map((day) => simulate(day, plan.get(day)!)),
        hotel ?? undefined,
      );
    // 저비용 요청이면 예산 안이어도 현재 비용의 10% 절감을 목표로 한다.
    const goal = strategy?.preferFree
      ? p.budget
      : Math.min(p.budget, summary().total * 0.9);
    while (summary().total > goal) {
      type Move = { saving: number; value: number; apply: () => void };
      const moves: Move[] = [];
      if (hotel && p.includeHotel && !input.keepHotel)
        for (const place of context)
          if (place.category === "hotel" && place.id !== hotel.id) {
            const saving = price(hotel, p) - price(place, p);
            moves.push({ saving, value: saving, apply: () => (hotel = place) });
          }
      for (const day of editable) {
        const visits = plan.get(day)!;
        const travelTime = (d: Day) =>
          d.visits.reduce((n, v) => n + v.travelMinutes, d.endTravelMinutes);
        const now = travelTime(simulate(day, visits));
        visits.forEach((v, i) => {
          const place = byId.get(v.placeId);
          if (!place || locks.includes(place.id)) return;
          const cost = price(place, p);
          const alternatives = candidates(day, (other) =>
            !themes(place, day).every((w) => matchesWanted(other, w)) ||
            (isReplacement(place, day) && !isReplacement(other, day))
              ? false
              : isKept(place, day) ||
                  input.replacements.some((r) => r.day === day) ||
                  ["restaurant", "cafe"].includes(place.category)
                ? other.category === place.category
                : ["sight", "activity"].includes(groupOf(other.category)),
          );
          for (const other of alternatives) {
            const next = visits.with(i, {
              placeId: other.id,
              reason: reason(other),
            });
            const result = simulate(day, next);
            const saving = cost - price(other, p);
            // 조금 아끼려고 먼 곳을 오가지 않도록 늘어난 이동 1분을 300원으로 친다.
            if (saving > 0 && fitsDay(p, result))
              moves.push({
                saving,
                value: saving - (travelTime(result) - now) * 300,
                apply: () => plan.set(day, next),
              });
          }
        });
      }
      const best = moves
        .filter((m) => m.saving > 0)
        .sort((a, b) => b.value - a.value)[0];
      if (best) {
        const savedHotel = hotel;
        best.apply();
        // 숙소를 바꾸면 이동 시간이 달라지므로 모든 날이 유효할 때만 확정한다.
        if (
          savedHotel !== hotel &&
          !dayNumbers(p).every((d) => fits(d, plan.get(d)!))
        )
          editable.forEach(trim);
        continue;
      }
      if (!strategy?.dropVisits) return;
      const expensive = editable
        .filter((day) => plan.get(day)!.length > 1)
        .flatMap((day) =>
          plan
            .get(day)!
            .filter((v) => !locks.includes(v.placeId) && byId.has(v.placeId))
            .map((v) => ({ day, place: byId.get(v.placeId)! })),
        )
        .filter(
          ({ day, place }) =>
            price(place, p) > 0 &&
            !isWanted(place, day) &&
            !isReplacement(place, day),
        )
        // 관심사를 채우는 마지막 장소는 다른 방법이 없을 때만 뺀다.
        .sort(
          (a, b) =>
            Number(isKept(a.place, a.day)) - Number(isKept(b.place, b.day)) ||
            price(b.place, p) - price(a.place, p),
        )[0];
      if (!expensive) return;
      plan.set(
        expensive.day,
        plan
          .get(expensive.day)!
          .filter((v) => v.placeId !== expensive.place.id),
      );
    }
  }
}
