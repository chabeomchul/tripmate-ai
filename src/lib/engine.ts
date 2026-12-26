import {
  days,
  type Preferences,
  type Place,
  type Day,
  type Draft,
  type Budget,
} from "@/types";
type Point = Pick<Place, "latitude" | "longitude">;
const airport = { latitude: 33.5113, longitude: 126.493 };
const minute = (s: string) =>
  Number(s.split(":")[0]) * 60 + Number(s.split(":")[1]);
const clock = (m: number) =>
  [Math.floor(m / 60), m % 60].map((x) => String(x).padStart(2, "0")).join(":");
// 구면 거리와 수단별 평균 속도를 이용한 교육용 추정치로 실제 경로와 다를 수 있다.
export function distance(a: Point, b: Point) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((a.latitude - b.latitude) * r) / 2) ** 2 +
    Math.cos(a.latitude * r) *
      Math.cos(b.latitude * r) *
      Math.sin(((a.longitude - b.longitude) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}
export function travel(
  a: Point,
  b: Point,
  mode: Preferences["transportation"],
) {
  const speed = { 렌터카: 37, 택시: 37, 대중교통: 23, 도보: 4 }[mode];
  return (
    Math.ceil((distance(a, b) * 1.25 * 60) / speed) +
    (mode === "대중교통" ? 15 : mode === "도보" ? 0 : 5)
  );
}
export function open(place: Place, start: string, end: string) {
  return (
    minute(start) >= minute(place.openTime) &&
    minute(end) <= minute(place.closeTime) &&
    minute(end) - minute(start) >= place.durationMinutes
  );
}
export function price(place: Place, p: Preferences) {
  switch (place.pricingType) {
    case "FREE":
      return 0;
    case "PER_PERSON":
      return p.adults * place.adultPrice + p.children * place.childPrice;
    case "PER_ROOM_PER_NIGHT":
      return (
        Math.ceil((p.adults + p.children) / Math.max(1, place.capacity)) *
        place.basePrice *
        (days(p) - 1)
      );
    case "PER_VEHICLE_PER_DAY":
      return (
        Math.ceil((p.adults + p.children) / Math.max(1, place.capacity)) *
        place.basePrice *
        days(p)
      );
    case "PER_GROUP":
      return (
        Math.ceil((p.adults + p.children) / Math.max(1, place.capacity)) *
        place.basePrice
      );
  }
}
function endpoint(name: string, all: Place[], errors: string[]) {
  if (name.includes("공항")) return airport;
  const found = all.find((a) => a.name === name);
  if (!found) errors.push(name + " 위치 미확인 · 공항 기준으로 추정");
  return found || airport;
}
export function schedule(
  p: Preferences,
  draft: Draft[],
  context: Place[],
  hotel?: Place,
  all: Place[] = context,
) {
  const errors: string[] = [];
  const from = endpoint(p.startLocation, all, errors),
    to = endpoint(p.endLocation, all, errors);
  const itinerary: Day[] = draft.map(({ day, visits }) => {
    let last: Point = day === 1 ? from : hotel || from;
    let time = Math.max(minute(p.dayStart), day === 1 ? minute(p.arrival) : 0);
    const result: Day["visits"] = [];
    for (const v of visits) {
      const place = context.find(
        (a) => a.id === v.placeId && a.category !== "hotel",
      );
      if (!place) {
        errors.push("검색 외 장소 차단 " + v.placeId);
        continue;
      }
      const travelMinutes = travel(last, place, p.transportation);
      const start = Math.max(time + travelMinutes, minute(place.openTime));
      time = start + place.durationMinutes;
      result.push({
        place,
        travelMinutes,
        cost: price(place, p),
        arrival: clock(start),
        departure: clock(time),
        reason: v.reason,
      });
      last = place;
    }
    const endTravelMinutes = travel(
      last,
      day === days(p) ? to : hotel || from,
      p.transportation,
    );
    return {
      day,
      date: new Date(Date.parse(p.startDate) + (day - 1) * 86400000)
        .toISOString()
        .slice(0, 10),
      visits: result,
      endArrival: clock(time + endTravelMinutes),
      endTravelMinutes,
    };
  });
  return { itinerary, errors };
}
export function budget(
  p: Preferences,
  itinerary: Day[],
  hotel?: Place,
): Budget {
  const count = p.adults + p.children,
    n = days(p);
  const accommodation = p.hotelBooked
    ? p.hotelPaid
    : hotel
      ? price(hotel, p)
      : 0;
  const transfers = itinerary.reduce((sum, d) => sum + d.visits.length + 1, 0);
  const transportation = p.transportBooked
    ? p.transportPaid
    : {
        렌터카: 65000 * n * Math.ceil(count / 5),
        도보: 0,
        택시: transfers * 16000 * Math.ceil(count / 4),
        대중교통: transfers * (p.adults * 1500 + p.children * 900),
      }[p.transportation];
  const costs = { food: 0, cafe: 0, attraction: 0, activity: 0, etc: p.etc };
  for (const { place, cost } of itinerary.flatMap((d) => d.visits)) {
    const key =
      place.category === "restaurant"
        ? "food"
        : place.category === "cafe"
          ? "cafe"
          : place.category === "activity"
            ? "activity"
            : "attraction";
    costs[key] += cost;
  }
  const gross =
    Object.values(costs).reduce((a, b) => a + b, 0) +
    accommodation +
    transportation;
  const paid =
    (p.hotelBooked ? p.hotelPaid : 0) +
    (p.transportBooked ? p.transportPaid : 0);
  const total =
    gross -
    (p.includeHotel ? 0 : accommodation) -
    (p.includeTransport ? 0 : transportation);
  return {
    ...costs,
    accommodation,
    transportation,
    total,
    gross,
    paid,
    outstanding: gross - paid,
    remaining: p.budget - total,
  };
}
export function validate(
  p: Preferences,
  itinerary: Day[],
  summary: Budget,
  context: Place[],
  locks: string[],
  hotel?: Place,
  previous: Day[] = [],
) {
  const errors: string[] = [];
  const seen = new Set<string>();
  if (summary.remaining < 0)
    errors.push("예산 초과 " + -summary.remaining + "원");
  if (days(p) > 1 && !p.hotelBooked && !hotel) errors.push("숙소 누락");
  if (
    hotel &&
    !context.some((a) => a.id === hotel.id && a.category === "hotel")
  )
    errors.push("숙소 검색 근거 누락");
  if (itinerary.length !== days(p)) errors.push("여행 기간 불일치");
  itinerary.forEach((d, i) => {
    if (
      d.day !== i + 1 ||
      Date.parse(d.date) !== Date.parse(p.startDate) + 86400000 * i
    )
      errors.push("여행 날짜 불일치");
    let time = Math.max(minute(p.dayStart), i === 0 ? minute(p.arrival) : 0);
    if (!d.visits.length) errors.push(d.day + "일차 방문지 없음");
    for (const v of d.visits) {
      const a = v.place;
      if (!context.some((x) => x.id === a.id))
        errors.push("검색 외 장소 " + a.id);
      if (seen.has(a.id)) errors.push("중복 방문 " + a.name);
      seen.add(a.id);
      if (!open(a, v.arrival, v.departure))
        errors.push("영업시간 위반 " + a.name);
      if (minute(v.arrival) < time) errors.push("시간 중복 " + a.name);
      if (minute(v.arrival) < time + v.travelMinutes)
        errors.push("이동 시간 부족 " + a.name);
      time = minute(v.departure);
    }
    if (
      minute(d.endArrival) < time + d.endTravelMinutes ||
      minute(d.endArrival) > minute(p.dayEnd)
    )
      errors.push(d.day + "일차 이동 또는 종료 시간 초과");
    if (
      d.day === days(p) &&
      minute(d.endArrival) > minute(p.departure) - p.buffer
    )
      errors.push("출발 전 여유 시간 부족");
  });
  for (const id of locks) {
    const before = previous.find((d) =>
      d.visits.some((v) => v.place.id === id),
    );
    if (
      !seen.has(id) ||
      (before &&
        !itinerary
          .find((d) => d.day === before.day)
          ?.visits.some((v) => v.place.id === id))
    )
      errors.push("고정 장소 누락 또는 날짜 변경 " + id);
  }
  return [...new Set(errors)];
}
