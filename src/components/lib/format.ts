import type { Budget, Category, Place, Preferences } from "@/types";

export const won = (value: number) => `${value.toLocaleString("ko-KR")}원`;

export const signedWon = (value: number) =>
  value === 0 ? "변동 없음" : `${value > 0 ? "+" : "−"}${won(Math.abs(value))}`;

// 날짜만 있는 값은 UTC로 읽고 UTC로 출력해야 시간대에 따라 하루가 밀리지 않는다.
const dayFormat = new Intl.DateTimeFormat("ko-KR", {
  month: "long",
  day: "numeric",
  weekday: "short",
  timeZone: "UTC",
});
export const dateLabel = (iso: string) => {
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? "날짜 미정" : dayFormat.format(date);
};

export const localIso = (offsetDays: number, base = new Date()) => {
  const d = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + offsetDays,
  );
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
};

export const minutesLabel = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}분`;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
};

export const elapsedLabel = (seconds: number) =>
  seconds < 60
    ? `${seconds}초`
    : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;

export const durationLabel = (ms?: number) => {
  if (ms === undefined) return "측정 전";
  if (ms >= 60_000) return elapsedLabel(Math.round(ms / 1000));
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}초`;
};

export const peopleLabel = (p: Pick<Preferences, "adults" | "children">) =>
  `성인 ${p.adults}명${p.children ? `, 어린이 ${p.children}명` : ""}`;

export const categoryLabels: Record<Category, string> = {
  attraction: "관광지",
  restaurant: "음식점",
  cafe: "카페",
  activity: "액티비티",
  indoor: "실내",
  hotel: "숙소",
};

export const pricingLabels: Record<Place["pricingType"], string> = {
  PER_PERSON: "1인 요금",
  PER_GROUP: "그룹 요금",
  PER_ROOM_PER_NIGHT: "객실 1박 요금",
  PER_VEHICLE_PER_DAY: "차량 1일 요금",
  FREE: "무료",
};

export type CostKey =
  | "accommodation"
  | "food"
  | "cafe"
  | "attraction"
  | "activity"
  | "transportation"
  | "etc";

export const costLabels: Record<CostKey, string> = {
  accommodation: "숙박",
  transportation: "교통",
  food: "식사",
  cafe: "카페",
  attraction: "관광·실내",
  activity: "액티비티",
  etc: "예비비",
};
export const costKeys = Object.keys(costLabels) as CostKey[];

/** 총비용에서 빠진 항목. 서버는 포함 여부와 관계없이 항목별 금액을 돌려준다. */
export const isExcluded = (key: CostKey, p: Preferences) =>
  (key === "accommodation" && !p.includeHotel) ||
  (key === "transportation" && !p.includeTransport);

export const costRows = (b: Budget, p: Preferences) =>
  costKeys.map((key) => ({
    key,
    label: costLabels[key],
    value: b[key],
    excluded: isExcluded(key, p),
  }));
