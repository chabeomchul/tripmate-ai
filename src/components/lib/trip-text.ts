import type { Trip } from "@/types";

const unique = (lines: string[]) => [
  ...new Set(lines.map((l) => l.trim()).filter(Boolean)),
];

/** 되돌린 변경의 사유. 응답 문장과 검증 오류에 겹치는 줄은 한 번만 남긴다. */
export const restoredReasons = (
  trip: Pick<Trip, "finalResponse" | "validationErrors">,
) =>
  unique([
    ...trip.finalResponse
      .split("\n")
      .map((line) => line.replace(/^\s*-\s+/, ""))
      // 이전 일정을 유지했다는 사실은 알림 제목이 이미 말한다.
      .filter((line) => !line.includes("이전 일정을 유지")),
    ...trip.validationErrors,
  ]);

/** 그래프는 도구가 쓴 여러 검색어를 " | "로 이어 하나의 query에 담는다. */
export const splitQueries = (query: string) => unique(query.split(" | "));
