import type { Place, Trip } from "@/types";

type Estimate = NonNullable<Place["estimated"]>[number];
export const isEstimated = (place: Place, key: Estimate) =>
  !!place.estimated?.includes(key);

/** 추정한 값 뒤에 붙이는 글. 확인된 값이면 빈 글이다. */
export const estimateMark = (place: Place, key: Estimate) =>
  isEstimated(place, key) ? " (추정)" : "";

/** 일정에 실제로 넣은 장소와 숙소 */
export const usedPlaces = (trip: Pick<Trip, "itinerary" | "hotel">) => [
  ...trip.itinerary.flatMap((d) => d.visits.map((v) => v.place)),
  ...(trip.hotel ? [trip.hotel] : []),
];

/** 총액에 들어간 비용 가운데 공식 요금이 없어 추정한 장소의 수와 금액 */
export function estimatedCost({
  itinerary,
  hotel,
  preferences: p,
  budgetSummary: b,
}: Pick<Trip, "itinerary" | "hotel" | "preferences" | "budgetSummary">) {
  const costs = itinerary
    .flatMap((d) => d.visits)
    .filter((v) => isEstimated(v.place, "price"))
    .map((v) => v.cost);
  // 예약한 숙소는 사용자가 적은 금액을 쓰고, 제외한 숙소는 총액에 없다.
  if (hotel && isEstimated(hotel, "price") && !p.hotelBooked && p.includeHotel)
    costs.push(b.accommodation);
  return { count: costs.length, amount: costs.reduce((a, c) => a + c, 0) };
}

const weekdays = ["일", "월", "화", "수", "목", "금", "토"];

// 외부 문장은 항상 글자로만 그린다. 자료에 섞인 <br>만 줄바꿈으로 바꾼다.
const plain = (text?: string) => text?.replace(/<br\s*\/?>/gi, "\n").trim();

/** 펼쳐서 보여 줄 원문. 없는 항목은 뺀다. */
export function officialRows(place: Place) {
  const { officialInfo: info, closedWeekdays, phone, checkedAt } = place;
  const closed = closedWeekdays
    ?.map((d) => weekdays[d])
    .filter(Boolean)
    .map((d) => `${d}요일`)
    .join(", ");
  return [
    { label: "이용 시간", value: plain(info?.hours) },
    { label: "이용 요금", value: plain(info?.price) },
    { label: "휴무", value: plain(info?.closed) || closed },
    { label: "전화", value: plain(phone) },
    { label: "자료 기준일", value: checkedAt },
  ].filter((r): r is { label: string; value: string } => !!r.value);
}

/** 번호 하나만 적힌 경우에만 전화 링크를 만든다. */
export const phoneHref = (value: string) =>
  /^\+?[\d\s()-]{7,20}$/.test(value)
    ? `tel:${value.replace(/[^\d+]/g, "")}`
    : undefined;
