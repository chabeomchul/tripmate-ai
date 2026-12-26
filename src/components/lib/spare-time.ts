import type { Day, Preferences } from "@/types";
import { minutesLabel } from "./format";

const toMinutes = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

// 하루의 출발 시각. 서버의 시간표 계산과 같이 첫날만 제주 도착 시각을 함께 본다.
export const dayStartTime = (
  day: Pick<Day, "day">,
  p: Pick<Preferences, "arrival" | "dayStart">,
) =>
  day.day === 1 && toMinutes(p.arrival) > toMinutes(p.dayStart)
    ? p.arrival
    : p.dayStart;

// 여유 시간 = 다음 도착 - (앞 장소의 출발 + 이동 시간).
// 첫 장소는 앞 장소가 없으므로 하루의 출발 시각부터 잰다.
export function spareTimes(
  day: Day,
  p: Pick<Preferences, "arrival" | "dayStart">,
) {
  let leave = dayStartTime(day, p);
  const gap = (arrival: string, travel: number) =>
    Math.max(0, toMinutes(arrival) - toMinutes(leave) - travel);
  const visits = day.visits.map((v) => {
    const spare = gap(v.arrival, v.travelMinutes);
    leave = v.departure;
    return spare;
  });
  return { visits, end: gap(day.endArrival, day.endTravelMinutes) };
}

// 짧은 간격까지 모두 적으면 일정표가 복잡해지므로 30분부터 알린다.
export const spareLabel = (minutes: number) =>
  minutes >= 30 ? `여유 시간 ${minutesLabel(minutes)}` : "";
