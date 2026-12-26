import { categories, days, type Category, type Hit, type Place, type Preferences, type SearchOptions } from "@/types";
import { price } from "@/lib/engine";

// 일정 생성에 필요한 카테고리별 후보 수.
export const quotas: Record<Category, number> = {
  attraction: 12, restaurant: 10, cafe: 6, activity: 8, indoor: 6, hotel: 4,
};

const expansions: [RegExp, string][] = [
  [/비\s*(오|가|올)|우천|장마/, "비 오는 날 실내 체험 박물관 전시"],
  [/아이|어린이|가족|중학생|청소년|부모/, "가족 어린이 청소년 체험"],
  [/무료|저렴|가성비|저비용/, "무료 저비용 산책 박물관"],
  [/카트/, "카트 레이싱 액티비티"],
  [/바다|해변|수영/, "바다 해변 해안 풍경"],
  [/맛집|먹|식당/, "맛집 탐방 식당 점심 저녁"],
  [/숙소|호텔|숙박/, "숙소 호텔 리조트 게스트하우스"],
];

// 규칙 기반 질의 변환·확장. LLM 호출이 없어 결과가 재현 가능하다.
export function expand({ query, preferences: p, preferFree, rainOnly }: SearchOptions) {
  const context = `${query} ${p?.notes ?? ""} ${preferFree ? "무료" : ""} ${rainOnly ? "우천" : ""}`;
  const extra = expansions.filter(([pattern]) => pattern.test(context)).map(([, text]) => text);
  if (p)
    extra.push(
      [...p.interests, p.children ? "가족 어린이 체험" : "", p.travelStyle === "여유롭게" ? "휴양" : "", p.notes.slice(0, 200)]
        .filter(Boolean)
        .join(" "),
    );
  return [...new Set([query, ...extra])];
}

const interestTags: Record<Preferences["interests"][number], string[]> = {
  자연경관: ["자연경관", "바다", "오름", "폭포", "숲"],
  "맛집 탐방": ["맛집 탐방"],
  "카페 투어": ["카페 투어"],
  액티비티: ["액티비티", "체험"],
  휴양: ["휴양"],
  가족여행: ["가족", "어린이"],
  "문화·역사": ["문화·역사", "박물관", "미술관", "예술"],
  쇼핑: ["쇼핑"],
  "사진 명소": ["사진 명소"],
};
const areas: [string, string[]][] = [
  ["동쪽", ["성산", "구좌", "표선", "조천", "우도"]],
  ["서쪽", ["애월", "한림", "한경", "대정"]],
  ["공항", ["제주"]],
];

function nearby(place: Place, text: string) {
  // '제주'는 모든 문장에 등장하므로 제주시 지역은 '제주시'로만 인정한다.
  if (text.includes(place.region === "제주" ? "제주시" : place.region)) return true;
  return areas.some(([word, regions]) => text.includes(word) && regions.includes(place.region));
}

export function mentions(place: Place, query: string) {
  return place.tags.filter((tag) => query.includes(tag)).length;
}

// 최종 점수 = 유사도 + 관심사·예산·위치·가족·무료 가산점. 유사도(similarity)와 점수(score)는 다른 값이다.
export function score(place: Place, similarity: number, o: SearchOptions, bonusScale = 1) {
  const p = o.preferences;
  const request = `${o.query} ${p?.notes ?? ""}`;
  let total = 0;
  // 키워드 일치 보강: 질문에 적힌 태그("카트", "녹차")를 가진 장소를 우대한다.
  // 일치한 조건이 많을수록 우대하되, 태그 나열이 점수를 지배하지 않도록 2개까지만 센다.
  total += 0.2 * Math.min(2, mentions(place, o.query));
  if (p) {
    if (p.interests.some((i) => interestTags[i].some((t) => place.tags.includes(t)))) total += 0.12;
    // 전체 예산에서 차지하는 비중이 클수록 가산점이 줄어든다.
    const share = price(place, p) / p.budget;
    total += 0.08 * Math.max(0, 1 - share * (place.category === "hotel" ? 2 : 4));
  }
  if (nearby(place, `${request} ${p?.accommodation ?? ""} ${p?.startLocation ?? ""}`)) total += 0.08;
  const family = (p?.children ?? 0) > 0 || /가족|아이|어린이|중학생|부모/.test(request);
  if (family && (place.tags.includes("가족") || place.tags.includes("어린이"))) total += 0.08;
  if (o.preferFree || /무료/.test(request)) {
    if (place.pricingType === "FREE") total += 0.4;
    else if (place.category !== "hotel" && place.adultPrice <= 5000) total += 0.15;
  }
  // 가산점만 배율을 곱한다. similarity는 모델이 계산한 코사인 값 그대로다.
  return similarity + bonusScale * total;
}

// 점수순 후보에서 topK개를 고른다. 일정용이면 카테고리별 자리를 먼저 확보한다.
export function select(ranked: Hit[], topK: number, o: SearchOptions) {
  const p = o.preferences;
  if (!p || o.category) return ranked.slice(0, topK);
  const needHotel = days(p) > 1 && !p.hotelBooked;
  const order: Category[] = ["hotel", "restaurant", "attraction", "indoor", "activity", "cafe"];
  const wanted = order.filter((c) => c !== "hotel" || needHotel);
  const total = categories.reduce((sum, c) => sum + quotas[c], 0);
  const picked = new Set<Hit>();
  const take = (category: Category, count: number) => {
    for (const hit of ranked.filter((h) => h.place.category === category).slice(0, count))
      if (picked.size < topK) picked.add(hit);
  };
  // 1차: 카테고리마다 최소 1곳, 2차: 후보 배분 비율만큼, 마지막: 남은 자리는 점수순.
  wanted.forEach((c) => take(c, 1));
  wanted.forEach((c) => take(c, Math.floor((topK * quotas[c]) / total)));
  for (const hit of ranked) if (picked.size < topK) picked.add(hit);
  return ranked.filter((h) => picked.has(h));
}
