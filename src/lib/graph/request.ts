import {
  preferences as preferencesSchema,
  type Category,
  type Day,
  type Preferences,
} from "@/types";
import { price, schedule } from "@/lib/engine";
import { places } from "@/lib/rag";
import type { RequestPatch } from "@/lib/ai/schemas";
import { fitsDay, styleTargets } from "./planner";
import { allowedOn, interestCategories } from "./rules";
import {
  dayNumbers,
  noConstraints,
  toDraft,
  unique,
  type Committed,
  type Constraints,
  type Replacement,
  type Update,
  type Wanted,
} from "./state";

const isTime = (v: string | null): v is string =>
  !!v && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

function mergePreferences(
  base: Preferences,
  patch: RequestPatch,
  notices: string[],
) {
  const next: Preferences = { ...base };
  if (patch.budget !== null) next.budget = patch.budget;
  if (patch.adults !== null) next.adults = patch.adults;
  if (patch.children !== null) next.children = patch.children;
  if (patch.transportation) next.transportation = patch.transportation;
  if (patch.travelStyle) next.travelStyle = patch.travelStyle;
  for (const key of ["arrival", "departure", "dayStart", "dayEnd"] as const) {
    const value = patch[key];
    if (isTime(value)) next[key] = value;
    else if (value)
      notices.push("시각을 해석하지 못해 반영하지 않음: " + value);
  }
  next.interests = unique([...base.interests, ...patch.interestsAdd]);
  const checked = preferencesSchema.safeParse(next);
  if (checked.success) return checked.data;
  notices.push("허용 범위를 벗어난 조건이라 기본 정보 변경을 반영하지 않음");
  return base;
}
function mergeWanted(
  current: Wanted[],
  added: RequestPatch["add"],
  itinerary: Day[],
) {
  const wanted = [...current];
  for (const { category, day, count, keyword } of added) {
    const existing = itinerary
      .filter((d) => day === null || d.day === day)
      .flatMap((d) => d.visits)
      .filter((v) => v.place.category === category).length;
    const same = wanted.findIndex(
      (w) => w.category === category && w.day === day,
    );
    const entry = {
      category,
      day,
      keyword,
      count: existing + Math.max(1, count),
    };
    if (same < 0) wanted.push(entry);
    else wanted[same] = entry;
  }
  return wanted;
}
/** 삭제한 장소 때문에 이전 "추가" 요청이 되살아나지 않도록 필요한 수를 줄인다. */
function releaseWanted(wanted: Wanted[], itinerary: Day[], removed: string[]) {
  return wanted
    .map((w) => {
      const left = itinerary
        .filter((d) => w.day === null || d.day === w.day)
        .flatMap((d) => d.visits)
        .filter(
          (v) =>
            v.place.category === w.category && !removed.includes(v.place.id),
        ).length;
      return { ...w, count: Math.min(w.count, left) };
    })
    .filter((w) => w.count > 0);
}
/** 추가 장소를 넣을 날: 허용된 방문 수 안에서 종료까지 여유가 가장 많은 날 */
function roomiestDay(p: Preferences, itinerary: Day[]) {
  const minutes = (s: string) =>
    Number(s.split(":")[0]) * 60 + Number(s.split(":")[1]);
  const slack = (d: Day) =>
    Math.min(
      minutes(p.dayEnd),
      d.day === itinerary.length ? minutes(p.departure) - p.buffer : Infinity,
    ) - minutes(d.endArrival);
  return [...itinerary].sort((a, b) => slack(b) - slack(a))[0].day;
}

/** 새 조건에 맞지 않지만 고정되어 바꾸지 않은 장소와 그 이유를 알린다. */
function lockedConflicts(
  visits: { day: number; visit: Day["visits"][number] }[],
  locks: string[],
  patch: RequestPatch,
  constraints: Constraints,
) {
  return visits.flatMap(({ day, visit: { place } }) => {
    if (!locks.includes(place.id)) return [];
    // 이전 대화에서 이미 알린 충돌을 매번 반복하지 않도록 이번 요청의 조건만 본다.
    const reason =
      patch.indoorDays.includes(day) && !place.indoor
        ? "야외 장소라 실내 조건에 맞지 않지만"
        : patch.rainDays.includes(day) && !place.rainAvailable
          ? "비 오는 날 이용하기 어렵지만"
          : constraints.avoidCategories.includes(place.category) &&
              patch.avoidCategories.includes(place.category)
            ? "제외하려는 종류지만"
            : null;
    return reason
      ? [
          `${day}일차 "${place.name}": ${reason} 고정되어 있어 그대로 두었습니다. 고정을 해제하면 조건에 맞는 장소로 바꿉니다.`,
        ]
      : [];
  });
}

/** 모델 또는 Mock 해석기가 만든 조건 변경을 검사해 그래프 상태로 바꾼다. */
export function applyPatch(
  base: Committed | null,
  start: Preferences,
  patch: RequestPatch,
): Update {
  const notices = patch.unresolved.map((v) => "반영하지 못한 요청: " + v);
  const preferences = mergePreferences(start, patch, notices);
  const all = dayNumbers(preferences);
  const inTrip = (d: number) => all.includes(d);
  const itinerary = base?.itinerary ?? [];
  const old = base?.constraints ?? noConstraints;
  const visits = itinerary.flatMap((d) =>
    d.visits.map((visit, index) => ({ day: d.day, index, visit })),
  );
  // 모델이 준 ID라도 현재 일정에 실제로 있는 것만 받아들인다.
  const present = (ids: string[]) =>
    unique(ids).filter((id) => visits.some((v) => v.visit.place.id === id));
  const kept = present(patch.keepPlaceIds);
  const removed = present(patch.removePlaceIds).filter(
    (v) => !kept.includes(v),
  );
  const replaced = present(patch.replacePlaceIds).filter(
    (v) => !kept.includes(v) && !removed.includes(v),
  );
  const gone = [...removed, ...replaced];
  // 사용자가 직접 지목해 삭제·교체한 장소는 고정도 함께 해제한다.
  const released = (base?.locks ?? []).filter((id) => gone.includes(id));
  if (released.length) notices.push("삭제·교체한 장소의 고정을 해제함");
  const locks = unique([...(base?.locks ?? []), ...kept]).filter(
    (id) => !gone.includes(id),
  );
  const replacements: Replacement[] = visits
    .filter((v) => replaced.includes(v.visit.place.id))
    .map(({ day, index, visit }) => ({
      placeId: visit.place.id,
      day,
      index,
      category: patch.replacement?.category ?? visit.place.category,
      indoor: patch.replacement?.indoor ?? false,
      maxCost: patch.replacement?.cheaper
        ? Math.max(0, price(visit.place, preferences) - 1)
        : null,
      keyword: patch.replacement?.keyword ?? null,
    }));
  const add = patch.add
    .filter((a) => a.category !== "hotel")
    .map((a) => ({
      ...a,
      day: a.day !== null && inTrip(a.day) ? a.day : null,
    }));
  const limit = patch.maxVisitsPerDay;
  const constraints: Constraints = {
    indoorDays: unique([
      ...(patch.clearWeather ? [] : old.indoorDays),
      ...patch.indoorDays.filter(inTrip),
    ]).sort(),
    rainDays: unique([
      ...(patch.clearWeather ? [] : old.rainDays),
      ...patch.rainDays.filter(inTrip),
    ]).sort(),
    lowCost: old.lowCost || patch.lowCost,
    maxVisitsPerDay: limit !== null && limit >= 1 ? limit : old.maxVisitsPerDay,
    excluded: unique([...old.excluded, ...gone]),
    avoidCategories: unique([
      ...old.avoidCategories,
      ...patch.avoidCategories,
    ]).filter((c) => !add.some((a) => a.category === c)),
    wanted: mergeWanted(
      releaseWanted(old.wanted, itinerary, removed).filter(
        (w) => !patch.avoidCategories.includes(w.category),
      ),
      add,
      itinerary,
    ),
  };
  notices.push(...lockedConflicts(visits, locks, patch, constraints));
  const common: Update = {
    preferences,
    constraints,
    locks,
    replacements,
    notices,
  };
  const styled = Object.fromEntries(
    all.map((d) => [
      d,
      Math.min(
        styleTargets[preferences.travelStyle],
        constraints.maxVisitsPerDay ?? Infinity,
      ),
    ]),
  );
  if (!base)
    return { ...common, editDays: all, needsPlanning: true, targets: styled };

  // 기존 일정에서 새 조건을 어기는 날만 골라 나머지 날의 타일을 보존한다.
  const draft = toDraft(itinerary).map((d) => ({
    ...d,
    visits: d.visits.filter((v) => !removed.includes(v.placeId)),
  }));
  const hotel = preferences.hotelBooked ? null : base.hotel;
  const { itinerary: rescheduled } = schedule(
    preferences,
    draft,
    base.context,
    hotel ?? undefined,
    places,
  );
  const edit = new Set<number>(replacements.map((r) => r.day));
  for (const d of rescheduled) {
    const over =
      constraints.maxVisitsPerDay !== null &&
      d.visits.length > constraints.maxVisitsPerDay;
    const broken = d.visits.some(
      (v) =>
        !locks.includes(v.place.id) && !allowedOn(v.place, d.day, constraints),
    );
    // 이전 시도가 이미 실패한 일정이라면 시간 문제는 검증 단계의 재시도에 맡긴다.
    if (over || broken || !fitsDay(preferences, d)) edit.add(d.day);
  }
  for (const a of add) edit.add(a.day ?? roomiestDay(preferences, rescheduled));
  const wholeTrip =
    patch.lowCost || patch.travelStyle || patch.interestsAdd.length > 0;
  if (wholeTrip) all.forEach((d) => edit.add(d));
  return {
    ...common,
    draft,
    hotel,
    editDays: [...edit].sort(),
    needsPlanning: edit.size > 0,
    targets: patch.travelStyle ? styled : {},
  };
}
export function categoriesNeeded(p: Preferences, c: Constraints): Category[] {
  return unique<Category>([
    "attraction",
    "indoor",
    "restaurant",
    ...interestCategories(p),
    ...c.wanted.map((w) => w.category),
  ]).filter((v) => !c.avoidCategories.includes(v));
}
