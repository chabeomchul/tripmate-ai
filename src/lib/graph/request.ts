import {
  preferences as preferencesSchema,
  type Category,
  type Day,
  type Place,
  type Preferences,
} from "@/types";
import { price, schedule } from "@/lib/engine";
import { places } from "@/lib/rag";
import type { RequestPatch } from "@/lib/ai/schemas";
import { fitsDay, styleTargets } from "./planner";
import {
  allowedOn,
  availableOn,
  interestCategories,
  keywordParts,
  matchesReplacement,
  matchesWanted,
} from "./rules";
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

const rejected = (text: string) => "반영하지 못한 요청: " + text;
/** 이름 뒤에 가고 싶다는 말만 있는 요청. "새벽에" 같은 다른 조건이 섞이면 맞지 않는다. */
const visitWish =
  /^(·(에도?|[을를은는이가도과와랑]|이랑|하고)?)+꼭?((가|보|가보|들르|방문하|구경하)고싶(어요?|습니다|다|음|네요|은데요?)|(넣어|추가해|포함해)(줘|주세요)|방문)?$/;
const refusal = /빼|제외|삭제|없애|말고|싫|않|안\s*가|지\s*마/;
const plainName = (name: string) => name.replace(/\[.*?\]|\(.*?\)|\s/g, "");

/** 해석하지 못한 문장이라도 이름을 말한 장소가 확정된 일정에 있으면 실패로 알리지 않는다. */
export function settleNamed(
  notices: string[],
  visited: Place[],
  request: string,
) {
  const here = new Set(visited.map((place) => plainName(place.name)));
  // "송악산 진지동굴"을 "송악산"으로 읽지 않도록 긴 이름부터 찾는다.
  const names = unique(places.map((place) => plainName(place.name))).sort(
    (a, b) => b.length - a.length,
  );
  return notices.flatMap((notice) => {
    if (!notice.startsWith(rejected(""))) return [notice];
    let rest = notice.slice(rejected("").length).replace(/\s/g, "");
    const asked = names.filter((name) => {
      const found = rest.includes(name);
      rest = rest.replaceAll(name, "·");
      return found;
    });
    // 쉼표로 나뉘어 이름만 남은 문장은 전체 요청에 빼 달라는 말이 없을 때만 가고 싶다는 뜻으로 본다.
    const wished =
      visitWish.test(rest) && (!rest.endsWith("·") || !refusal.test(request));
    const missing = asked.filter((name) => !here.has(name));
    if (!wished || missing.length === asked.length) return [notice];
    return missing.length ? [rejected(`${missing.join(", ")} 방문`)] : [];
  });
}
const on = (day: number | null) => (day === null ? "" : `${day}일차 `);

function mergePreferences(
  base: Preferences,
  patch: RequestPatch,
  notices: string[],
) {
  const changes: Partial<Preferences> = {};
  if (patch.budget !== null) changes.budget = patch.budget;
  if (patch.adults !== null) changes.adults = patch.adults;
  if (patch.children !== null) changes.children = patch.children;
  if (patch.transportation) changes.transportation = patch.transportation;
  if (patch.travelStyle) changes.travelStyle = patch.travelStyle;
  for (const key of ["arrival", "departure", "dayStart", "dayEnd"] as const) {
    const value = patch[key];
    if (isTime(value)) changes[key] = value;
    else if (value)
      notices.push("시각을 해석하지 못해 반영하지 않음: " + value);
  }
  if (patch.interestsAdd.length)
    changes.interests = unique([...base.interests, ...patch.interestsAdd]);
  const checked = preferencesSchema.safeParse({ ...base, ...changes });
  if (checked.success)
    return {
      preferences: checked.data,
      changed: Object.keys(changes).length > 0,
    };
  notices.push("허용 범위를 벗어난 조건이라 기본 정보 변경을 반영하지 않음");
  return { preferences: base, changed: false };
}

type Placed = { day: number; visit: Day["visits"][number] };
type Scope = {
  preferences: Preferences;
  tripDays: number[];
  constraints: Constraints;
  locks: string[];
  /** 이번 요청으로 삭제·교체되지 않고 남는 방문지 */
  staying: Placed[];
};
/** 이 소재로 채울 수 있는 장소 수. 이미 다른 날에 있는 장소는 다시 쓸 수 없다. */
function supply(
  w: Wanted,
  { preferences, tripDays, constraints, locks, staying }: Scope,
) {
  const scope = w.day === null ? tripDays : [w.day];
  // 새로 추가를 요청한 종류는 이전의 "제외" 조건보다 우선한다.
  const c = { ...constraints, avoidCategories: [] };
  return places.filter((place) => {
    if (!matchesWanted(place, w)) return false;
    const placed = staying.find((v) => v.visit.place.id === place.id);
    if (placed && !scope.includes(placed.day)) return false;
    return (
      (placed && locks.includes(place.id)) ||
      scope.some((day) => availableOn(place, day, c, preferences))
    );
  }).length;
}
/** 이전 요청을 새 조건에 맞게 줄인다. 사용자가 직접 뺀 장소를 되살리지 않는다. */
function releaseWanted(
  wanted: Wanted[],
  visits: Placed[],
  scope: Scope,
  refilled: (visit: Placed, w: Wanted) => boolean,
  notices: string[],
) {
  return wanted
    .map((w) => {
      const now = visits.filter(
        (v) =>
          (w.day === null || v.day === w.day) &&
          matchesWanted(v.visit.place, w),
      );
      const left = now.filter(
        (v) => scope.staying.includes(v) || refilled(v, w),
      );
      const count =
        left.length < now.length ? Math.min(w.count, left.length) : w.count;
      if (!w.keyword) return { ...w, count };
      const possible = Math.min(count, supply(w, scope));
      // 최신 요청이 우선이므로 전에 요청한 소재 때문에 새 조건을 거절하지 않는다.
      if (possible < count)
        notices.push(
          `전에 요청한 ${on(w.day)}"${w.keyword}"은(는) 새 조건에 맞는 장소가 부족해 더 이상 요구하지 않습니다.`,
        );
      return { ...w, count: possible };
    })
    .filter((w) => w.count > 0);
}
/**
 * 추가 요청을 필요한 방문 수로 바꾼다. 소재가 있으면 소재별 수와 종류 전체 수를 함께 늘려
 * 기존 장소를 소재가 맞는 곳으로 바꾸기만 하고 끝내지 않게 한다.
 */
function addWanted(
  current: Wanted[],
  requests: RequestPatch["add"],
  visits: Placed[],
  scope: Scope,
  refilled: (visit: Placed, w: Wanted) => boolean,
  notices: string[],
) {
  const wanted = [...current];
  const raised = new Set<Wanted>();
  const accepted: RequestPatch["add"] = [];
  const find = (w: Omit<Wanted, "count">) =>
    wanted.findIndex(
      (o) =>
        o.category === w.category && o.day === w.day && o.keyword === w.keyword,
    );
  function start(w: Wanted) {
    const same = wanted[find(w)];
    if (same && raised.has(same)) return same.count;
    return visits.filter(
      (v) =>
        (w.day === null || v.day === w.day) &&
        matchesWanted(v.visit.place, w) &&
        (scope.staying.includes(v) || refilled(v, w)),
    ).length;
  }
  function raise(w: Wanted, count: number) {
    const entry = { ...w, count: start(w) + count };
    const index = find(w);
    if (index < 0) wanted.push(entry);
    else wanted[index] = entry;
    raised.add(entry);
  }
  for (const request of requests) {
    const { category, day } = request;
    const keyword = keywordParts(request.keyword).length
      ? request.keyword!.trim()
      : null;
    let count = request.count;
    if (count < 1) {
      notices.push(
        rejected(`추가할 곳 수 ${count}곳은 쓸 수 없어 1곳으로 처리했습니다.`),
      );
      count = 1;
    }
    const total = { category, day, keyword: null, count: 0 };
    if (keyword) {
      const entry = { ...total, keyword };
      const room = supply(entry, scope) - start(entry);
      if (room < count)
        notices.push(
          rejected(
            `${on(day)}"${keyword}" 추가. 이미 넣었거나 제외한 곳을 빼면 조건에 맞는 장소가 ${room > 0 ? `부족해 ${count}곳 중 ${room}곳만 반영합니다.` : "없습니다."}`,
          ),
        );
      if (room <= 0) continue;
      count = Math.min(count, room);
      raise(entry, count);
    }
    raise(total, count);
    accepted.push(request);
  }
  return { wanted, accepted };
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
  const notices = patch.unresolved.map(rejected);
  const { preferences, changed } = mergePreferences(start, patch, notices);
  const all = dayNumbers(preferences);
  const itinerary = base?.itinerary ?? [];
  const old = base?.constraints ?? noConstraints;
  const visits = itinerary.flatMap((d) =>
    d.visits.map((visit, index) => ({ day: d.day, index, visit })),
  );
  // 해석 결과에서 쓸 수 없는 값은 버리되, 버릴 때마다 사용자에게 알린다.
  function inTrip(day: number) {
    if (all.includes(day)) return true;
    notices.push(
      rejected(`${day}일차는 여행 기간(1~${all.length}일차)에 없습니다.`),
    );
    return false;
  }
  function present(ids: string[]) {
    const known = unique(ids).filter((id) =>
      visits.some((v) => v.visit.place.id === id),
    );
    if (known.length < unique(ids).length)
      notices.push(
        rejected("현재 일정에 없는 장소는 유지·삭제·교체할 수 없습니다."),
      );
    return known;
  }
  const kept = present(patch.keepPlaceIds);
  const removed = present(patch.removePlaceIds).filter(
    (v) => !kept.includes(v),
  );
  const indoorDays = patch.indoorDays.filter(inTrip);
  const rainDays = patch.rainDays.filter(inTrip);
  const weather = {
    indoorDays: unique([
      ...(patch.clearWeather ? [] : old.indoorDays),
      ...indoorDays,
    ]).sort(),
    rainDays: unique([
      ...(patch.clearWeather ? [] : old.rainDays),
      ...rainDays,
    ]).sort(),
  };

  const asked = present(patch.replacePlaceIds).filter(
    (v) => !kept.includes(v) && !removed.includes(v),
  );
  const replacements: Replacement[] = [];
  for (const { day, index, visit } of visits) {
    if (!asked.includes(visit.place.id)) continue;
    const wish = patch.replacement;
    const keyword = keywordParts(wish?.keyword ?? null).length
      ? wish!.keyword!.trim()
      : null;
    const replacement: Replacement = {
      placeId: visit.place.id,
      day,
      index,
      category: wish?.category ?? visit.place.category,
      indoor: wish?.indoor ?? false,
      maxCost: wish?.cheaper
        ? Math.max(0, price(visit.place, preferences) - 1)
        : null,
      keyword,
    };
    if (replacement.category === "hotel") {
      notices.push(rejected("방문지를 숙소로 교체할 수 없습니다."));
      continue;
    }
    const options = places.filter(
      (place) =>
        !visits.some((v) => v.visit.place.id === place.id) &&
        matchesReplacement(place, price(place, preferences), replacement) &&
        availableOn(
          place,
          day,
          { ...old, ...weather, avoidCategories: [] },
          preferences,
        ),
    );
    // 없는 소재로는 아무리 다시 계획해도 바꿀 수 없으므로 원래 장소를 지킨다.
    if (
      keyword &&
      options.length <=
        replacements.filter((r) => r.category === replacement.category).length
    ) {
      notices.push(
        rejected(
          `"${visit.place.name}"을(를) "${keyword}" 장소로 교체. 조건에 맞는 장소가 없어 그대로 두었습니다.`,
        ),
      );
      continue;
    }
    replacements.push(replacement);
  }
  const gone = [...removed, ...replacements.map((r) => r.placeId)];
  // 사용자가 직접 지목해 삭제·교체한 장소는 고정도 함께 해제한다.
  const released = (base?.locks ?? []).filter((id) => gone.includes(id));
  if (released.length) notices.push("삭제·교체한 장소의 고정을 해제함");
  const locks = unique([...(base?.locks ?? []), ...kept]).filter(
    (id) => !gone.includes(id),
  );

  const visitable = (category: Category) => {
    if (category !== "hotel") return true;
    notices.push(rejected("숙소는 방문지로 추가하거나 제외할 수 없습니다."));
    return false;
  };
  const requests = patch.add.filter(
    (a) => visitable(a.category) && (a.day === null || inTrip(a.day)),
  );
  const avoid = patch.avoidCategories.filter(visitable);
  const limit = patch.maxVisitsPerDay;
  const limited = limit !== null && limit >= 1;
  if (limit !== null && !limited)
    notices.push(rejected(`하루 방문 수 ${limit}곳은 적용할 수 없습니다.`));

  const conditions: Constraints = {
    ...weather,
    lowCost: old.lowCost || patch.lowCost,
    maxVisitsPerDay: limited ? limit : old.maxVisitsPerDay,
    excluded: unique([...old.excluded, ...gone]),
    avoidCategories: unique([...old.avoidCategories, ...avoid]),
    wanted: [],
  };
  const scope: Scope = {
    preferences,
    tripDays: all,
    constraints: conditions,
    locks,
    staying: visits.filter((v) => !gone.includes(v.visit.place.id)),
  };
  // 같은 종류로 교체하는 자리는 다시 채워지므로 종류 전체 수에서는 빼지 않는다.
  const refilled = ({ visit }: Placed, w: Wanted) =>
    !w.keyword &&
    replacements.some(
      (r) => r.placeId === visit.place.id && r.category === w.category,
    );
  const { wanted, accepted } = addWanted(
    releaseWanted(
      old.wanted.filter((w) => !avoid.includes(w.category)),
      visits,
      scope,
      refilled,
      notices,
    ),
    requests,
    visits,
    scope,
    refilled,
    notices,
  );
  const constraints: Constraints = {
    ...conditions,
    avoidCategories: conditions.avoidCategories.filter(
      (c) => !accepted.some((a) => a.category === c),
    ),
    wanted,
  };
  const applied =
    changed ||
    patch.clearWeather ||
    patch.lowCost ||
    limited ||
    [indoorDays, rainDays, kept, gone, avoid, accepted].some((v) => v.length);
  notices.push(...lockedConflicts(visits, locks, patch, constraints));
  const common: Update = {
    preferences,
    constraints,
    locks,
    replacements,
    notices: unique(notices),
    applied,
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
  // 불가능한 예산으로 끝난 첫 요청은 일정이 비어 있으므로 처음부터 계획한다.
  if (!base || !visits.length)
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
  for (const a of accepted)
    edit.add(a.day ?? roomiestDay(preferences, rescheduled));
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
