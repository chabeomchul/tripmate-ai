import type { Trip } from "@/types";
import type { describeMode } from "./ai-mode";
import { costRows, dateLabel, minutesLabel, peopleLabel, won } from "./format";
import { spareLabel, spareTimes } from "./spare-time";

// 표 안의 세로줄과 줄바꿈은 Markdown 표를 깨뜨린다.
const cell = (text: string) => text.replaceAll("|", "\\|").replace(/\s+/g, " ");

// 이동 시간 뒤에 여유 시간이 있을 때만 덧붙인다.
const travelText = (minutes: number, spare: number) =>
  [minutesLabel(minutes), spareLabel(spare)].filter(Boolean).join(", ");

export function tripToMarkdown(
  trip: Trip,
  mode?: ReturnType<typeof describeMode>,
) {
  const { preferences: p, budgetSummary: b } = trip;
  const lines = [
    `# 제주 여행 일정 (${p.startDate} ~ ${p.endDate})`,
    "",
    `- 인원: ${peopleLabel(p)}`,
    `- 이동 수단: ${p.transportation}`,
    `- 관심사: ${p.interests.join(", ")}`,
    `- 예산: ${won(p.budget)}`,
    `- 예상 비용: ${won(b.total)} (항공료 제외)`,
    `- 숙소: ${trip.hotel?.name ?? (p.hotelBooked ? `예약 완료 ${p.accommodation}`.trim() : "없음")}`,
    "",
  ];
  if (mode) lines.push(`> ${mode.title}. ${mode.detail}`, "");
  // 되돌린 변경의 오류는 내려받는 일정의 문제가 아니다.
  if (!trip.isValid && !trip.restored)
    lines.push(
      "## 확인이 필요한 조건",
      "",
      ...trip.validationErrors.map((e) => `- ${e}`),
      "",
    );
  if (trip.finalResponse && !trip.restored) lines.push(trip.finalResponse, "");
  for (const day of trip.itinerary) {
    const spare = spareTimes(day, p);
    lines.push(
      `## ${day.day}일차, ${dateLabel(day.date)}`,
      "",
      "| 시간 | 장소 | 이동(추정) | 비용 | 추천 이유 |",
      "| --- | --- | --- | --- | --- |",
      ...day.visits.map(
        (v, i) =>
          `| ${v.arrival}~${v.departure} | ${cell(v.place.name)} | ${travelText(v.travelMinutes, spare.visits[i])} | ${won(v.cost)} | ${cell(v.reason)} |`,
      ),
      "",
      `도착 ${day.endArrival} (마지막 이동 약 ${travelText(day.endTravelMinutes, spare.end)})`,
      "",
    );
  }
  lines.push(
    "## 예상 비용",
    "",
    "| 항목 | 금액 |",
    "| --- | ---: |",
    ...costRows(b, p).map(
      (r) =>
        `| ${r.label}${r.excluded ? " (총액에서 제외)" : ""} | ${won(r.value)} |`,
    ),
    `| 총액 | ${won(b.total)} |`,
    `| 남은 예산 | ${won(b.remaining)} |`,
    "",
    "이동 시간은 직선거리로 계산한 추정치입니다. 샘플 장소의 가격과 영업시간은 실제와 다를 수 있으니 방문 전에 확인하세요.",
    "",
  );
  return lines.join("\n");
}
