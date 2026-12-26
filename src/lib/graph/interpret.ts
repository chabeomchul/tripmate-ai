import type { Category, Place } from "@/types";
import { emptyPatch, type RequestPatch } from "@/lib/ai/schemas";

type Scope = {
  dayCount: number;
  itinerary: { day: number; places: Place[] }[];
};
const categoryWords: [Category, RegExp][] = [
  ["cafe", /카페|커피|디저트/],
  ["restaurant", /맛집|식당|음식점/],
  ["indoor", /박물관|미술관|전시/],
  ["activity", /체험|액티비티|카트|승마|서핑/],
  ["attraction", /관광지|명소/],
];
const keywords = /카트|승마|서핑|도자기|감귤|요트|잠수함/;
const keywordsIn = (text: string) => [
  ...new Set(text.match(new RegExp(keywords, "g")) ?? []),
];
const numerals: Record<string, number> = {
  한: 1,
  두: 2,
  세: 3,
  네: 4,
  다섯: 5,
  여섯: 6,
};
// 어느 장소에나 붙는 말로는 특정 장소를 가리킬 수 없다.
const generic =
  /^(제주도?|실내|야외|카페|커피|체험|맛집|식당|음식점|관광지|명소|여행|일정|장소|유지|고정|그대로|나머지|추가|변경|삭제|제외|교체|대신|다른|첫날|마지막|둘째|셋째|날은?|우천|무료|가족|아이|박물관|미술관|전시|액티비티|공항)$/;
const particle = /(은|는|이|가|을|를|도|만|로|으로|에|에서|와|과|랑)$/;

function toNumber(text: string) {
  return numerals[text] ?? Number(text);
}
/** 여행 기간을 벗어난 일차도 그대로 돌려준다. 버리면 "모든 날"로 잘못 읽힌다. */
function daysIn(text: string, count: number): number[] {
  const found: number[] = [];
  if (/첫째?\s*날/.test(text)) found.push(1);
  if (/둘째\s*날|둘쨋날|이튿날/.test(text)) found.push(2);
  if (/셋째\s*날/.test(text)) found.push(3);
  ["넷", "다섯", "여섯", "일곱"].forEach((word, i) => {
    if (new RegExp(word + "째\\s*날").test(text)) found.push(i + 4);
  });
  for (const m of text.matchAll(/(\d{1,2})\s*일\s*[차째]/g))
    found.push(Number(m[1]));
  if (/마지막\s*날/.test(text)) found.push(count);
  return [...new Set(found)];
}
function timeIn(text: string, afternoonHint: boolean) {
  const m = text.match(
    /(오전|오후|아침|저녁|밤|낮)?\s*(\d{1,2})\s*(?:시|:(?=\d{2}))\s*(?:(\d{1,2})\s*분?|(반))?/,
  );
  if (!m) return null;
  let hour = Number(m[2]);
  const pm = m[1] ? /오후|저녁|밤|낮/.test(m[1]) : afternoonHint && hour < 7;
  if (pm && hour < 12) hour += 12;
  const min = m[4] ? 30 : Number(m[3] || 0);
  if (hour > 23 || min > 59) return null;
  return [hour, min].map((v) => String(v).padStart(2, "0")).join(":");
}
function amount(text: string) {
  const m =
    text.match(
      /(?:예산|경비|총액?|전체)[^\d]{0,12}([\d,.]+)\s*(만|천)?\s*원?/,
    ) ||
    (/예산|경비|총액|전체/.test(text)
      ? text.match(/([\d,.]+)\s*(만|천)?\s*원/)
      : null);
  if (!m) return null;
  const unit = m[2] === "만" ? 10000 : m[2] === "천" ? 1000 : 1;
  const value = Math.round(Number(m[1].replaceAll(",", "")) * unit);
  // "예산 3일치"처럼 금액이 아닌 숫자를 예산으로 오해하지 않는다.
  return value >= 1000 ? value : null;
}
function mentions(clause: string, place: Place) {
  const compact = clause.replace(/\s/g, "");
  if (compact.includes(place.name.replace(/\s/g, ""))) return true;
  return clause
    .split(/[\s,.!?]+/)
    .map((w) => w.replace(particle, ""))
    .some(
      (w) =>
        w.length >= 2 &&
        !generic.test(w) &&
        (place.name.includes(w) || place.tags.some((t) => t === w)),
    );
}
/**
 * Mock 전용 조건 해석기. 정규식으로 자주 쓰는 표현만 결정적으로 읽는다.
 * 실제 AI 모드가 실패해도 이 해석기로 대체하지 않는다.
 */
export function interpretLocally(
  text: string,
  scope: Scope,
  people: number,
): RequestPatch {
  const patch = emptyPatch();
  const all = Array.from({ length: scope.dayCount }, (_, i) => i + 1);
  const existing = scope.itinerary.flatMap((d) =>
    d.places.map((place) => ({ day: d.day, place })),
  );
  let currentDays: number[] = [];
  // "비 예보가 있어. 둘째 날은 실내로"처럼 날짜가 뒤에 나오면 그 날짜로 이해한다.
  const later = daysIn(text, scope.dayCount);
  const anywhere = later.length ? later : all;
  // "~하고 ~해줘"를 절로 나누되 "하고 싶어"는 나누지 않는다.
  const clauses = text
    .split(/[,.!?\n](?!\d)|그리고|(?<=[하꾸이리넣빼])고\s+(?!싶)/)
    .map((c) => c.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    const before = JSON.stringify(patch);
    const mentioned = daysIn(clause, scope.dayCount);
    if (mentioned.length) currentDays = mentioned;
    // 없는 날만 가리키는 요청을 다른 날에 적용하지 않는다.
    if (mentioned.length && !mentioned.some((d) => all.includes(d))) {
      patch.unresolved.push(
        `${clause} (여행은 ${scope.dayCount}일차까지입니다)`,
      );
      continue;
    }
    const scoped = currentDays.length ? currentDays : anywhere;

    const money = amount(clause);
    if (money)
      patch.budget = /1\s*인당|인당|한\s*명당/.test(clause)
        ? money * people
        : money;
    for (const [field, word] of [
      ["adults", /(?:어른|성인)\s*(\d{1,2})\s*명/],
      ["children", /(?:아이|어린이|청소년|자녀)\s*(\d{1,2})\s*명/],
    ] as const) {
      const m = clause.match(word);
      if (m) patch[field] = Number(m[1]);
    }
    const vehicle = clause.match(/(렌터카|대중교통|버스|택시|도보)(?:으로|로)/);
    if (vehicle)
      patch.transportation = (
        vehicle[1] === "버스" ? "대중교통" : vehicle[1]
      ) as RequestPatch["transportation"];
    if (/여유롭|여유 있|느긋|천천히/.test(clause))
      patch.travelStyle = "여유롭게";
    if (/알차|빡빡하게|많이 보고/.test(clause)) patch.travelStyle = "알차게";

    if (/공항|비행기|출발|귀가|도착/.test(clause)) {
      const arriving =
        /첫째?\s*날|제주(도|국제공항|공항)?에?\s*도착/.test(clause) &&
        !/마지막/.test(clause);
      const time = timeIn(clause, !arriving);
      if (time) patch[arriving ? "arrival" : "departure"] = time;
    } else if (/마무리|종료|끝내|까지만/.test(clause)) {
      patch.dayEnd = timeIn(clause, true);
    } else if (/시(\s*반|\s*\d+분)?\s*부터|시에?\s*시작/.test(clause)) {
      patch.dayStart = timeIn(clause, false);
    }

    const limit =
      /하루|방문\s*수|일차|날/.test(clause) &&
      clause.match(
        /(\d{1,2}|한|두|세|네|다섯|여섯)\s*(?:곳|군데|개|장소)\s*(?:만|까지|이하|이내|로|씩|정도|제한)/,
      );
    if (limit) patch.maxVisitsPerDay = toNumber(limit[1]);

    const relax = /야외도?.*(괜찮|좋|가능)|(실내|우천).*(해제|취소)/.test(
      clause,
    );
    if (relax) patch.clearWeather = true;
    else {
      if (/실내/.test(clause)) patch.indoorDays.push(...scoped);
      if (
        /우천|장마|(?<![가-힣])비(가|도|는)?\s*(오|온|올|와|내리|예보|소식)/.test(
          clause,
        )
      )
        patch.rainDays.push(...scoped);
    }
    if (/저렴|무료|가성비|아끼|절약|저비용|저예산|싸게/.test(clause))
      patch.lowCost = true;

    const keep = /유지|고정|그대로|빼지|남겨|남기/.test(clause);
    const swap = /대신|교체|다른\s*(곳|데|장소)/.test(clause);
    const remove = !keep && /빼|삭제|제외|없애|안 가/.test(clause);
    const want =
      !keep && !remove && /추가|넣|더|싶|위주|포함|원해|중심|많이/.test(clause);
    const named = existing.filter((e) => mentions(clause, e.place));
    const words = categoryWords.filter(([, pattern]) => pattern.test(clause));
    if (named.length && (keep || swap || remove)) {
      const ids = named.map((e) => e.place.id);
      if (keep) patch.keepPlaceIds.push(...ids);
      else if (swap) patch.replacePlaceIds.push(...ids);
      else patch.removePlaceIds.push(...ids);
    } else if (words.length && keep) {
      const kept = existing.filter(
        (e) =>
          (!currentDays.length || currentDays.includes(e.day)) &&
          !keywords.test(clause) &&
          words.some(([category]) => category === e.place.category),
      );
      if (kept.length) patch.keepPlaceIds.push(...kept.map((e) => e.place.id));
      else patch.unresolved.push(`일정에 없는 장소 유지: ${clause}`);
    } else if (words.length && remove) {
      patch.avoidCategories.push(...words.map(([category]) => category));
    } else if (words.length && want) {
      for (const [category, pattern] of words) {
        const count = clause.match(
          new RegExp(
            `(?:${pattern.source})[을를은는도]?\\s*(\\d|한|두|세)\\s*(?:곳|군데|개)`,
          ),
        );
        // 여러 종류를 함께 말하면 소재는 체험에만 붙인다("카트랑 카페 추가").
        const named =
          words.length === 1 || category === "activity"
            ? keywordsIn(clause)
            : [];
        for (const keyword of named.length ? named : [null])
          patch.add.push({
            category,
            day: mentioned.length ? mentioned[0] : (currentDays[0] ?? null),
            count: count && named.length < 2 ? toNumber(count[1]) : 1,
            keyword,
          });
      }
    }
    if (
      /청소년|중학생|고등학생|가족/.test(clause) &&
      /체험|함께|여행/.test(clause)
    )
      patch.interestsAdd.push("가족여행", "액티비티");
    if (
      before === JSON.stringify(patch) &&
      !mentioned.length &&
      !(keep && /나머지|일정/.test(clause))
    )
      patch.unresolved.push(clause);
  }
  // 교체 버튼과 함께 온 짧은 조건("실내로", "더 저렴한 카페로")도 같은 문장에서 읽는다.
  patch.replacement = {
    category: categoryWords.find(([, w]) => w.test(text))?.[0] ?? null,
    indoor: /실내|우천/.test(text),
    cheaper: patch.lowCost,
    // "승마 대신 카트로"에서 새로 원하는 것은 뒤에 나온 소재다.
    keyword: keywordsIn(text.split(/대신|말고/).at(-1)!)[0] ?? null,
  };
  return patch;
}
