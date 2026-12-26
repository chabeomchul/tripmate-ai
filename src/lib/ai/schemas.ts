import { z } from "zod";
import { categories, interests } from "@/types";

// OpenAI strict JSON Schema는 선택 필드를 허용하지 않으므로 "없음"을 null 또는 빈 배열로 표현한다.
const day = z.number().int();
export const requestPatch = z.object({
  budget: z
    .number()
    .int()
    .nullable()
    .describe("총예산(원). 언급이 없으면 null"),
  adults: z.number().int().nullable(),
  children: z.number().int().nullable(),
  transportation: z.enum(["렌터카", "대중교통", "택시", "도보"]).nullable(),
  travelStyle: z.enum(["여유롭게", "보통", "알차게"]).nullable(),
  arrival: z.string().nullable().describe("첫날 도착 시각 HH:MM"),
  departure: z
    .string()
    .nullable()
    .describe("마지막 날 공항에 가야 하는 시각 또는 출발 시각 HH:MM"),
  dayStart: z.string().nullable().describe("하루 시작 HH:MM"),
  dayEnd: z.string().nullable().describe("하루 종료 HH:MM"),
  interestsAdd: z.array(z.enum(interests)),
  indoorDays: z
    .array(day)
    .describe("실내 장소만 원하는 일차. 전체면 모든 일차"),
  rainDays: z.array(day).describe("비가 와서 우천 가능 장소만 필요한 일차"),
  clearWeather: z.boolean().describe("기존 실내·우천 제한 해제 요청이면 true"),
  lowCost: z.boolean().describe("무료·저비용 선호 요청이면 true"),
  maxVisitsPerDay: z.number().int().nullable(),
  add: z.array(
    z.object({
      category: z.enum(categories),
      day: day.nullable(),
      count: z.number().int().describe("새로 추가할 곳 수"),
      keyword: z.string().nullable().describe("카트, 승마 같은 구체적 소재"),
    }),
  ),
  avoidCategories: z.array(z.enum(categories)),
  keepPlaceIds: z.array(z.string()).describe("유지·고정할 현재 일정의 장소 ID"),
  removePlaceIds: z.array(z.string()).describe("삭제할 현재 일정의 장소 ID"),
  replacePlaceIds: z
    .array(z.string())
    .describe("다른 곳으로 교체할 현재 일정의 장소 ID"),
  replacement: z
    .object({
      category: z.enum(categories).nullable(),
      indoor: z.boolean(),
      cheaper: z.boolean(),
      keyword: z.string().nullable(),
    })
    .nullable()
    .describe("교체 장소에 붙은 조건. 교체 요청이 아니면 null"),
  unresolved: z
    .array(z.string())
    .describe("위 필드로 표현할 수 없어 반영하지 못한 요청"),
});
export type RequestPatch = z.infer<typeof requestPatch>;
export function emptyPatch(): RequestPatch {
  return {
    budget: null,
    adults: null,
    children: null,
    transportation: null,
    travelStyle: null,
    arrival: null,
    departure: null,
    dayStart: null,
    dayEnd: null,
    interestsAdd: [],
    indoorDays: [],
    rainDays: [],
    clearWeather: false,
    lowCost: false,
    maxVisitsPerDay: null,
    add: [],
    avoidCategories: [],
    keepPlaceIds: [],
    removePlaceIds: [],
    replacePlaceIds: [],
    replacement: null,
    unresolved: [],
  };
}

// 시간과 가격은 모델에게 맡기지 않는다. 모델은 장소 ID의 순서와 이유만 고른다.
export const itineraryPlan = z.object({
  hotelId: z.string().nullable(),
  days: z.array(
    z.object({
      day,
      visits: z.array(
        z.object({
          placeId: z.string(),
          reason: z.string().describe("선택 이유 한 문장"),
        }),
      ),
    }),
  ),
});
export type ItineraryPlan = z.infer<typeof itineraryPlan>;

export const strategies = [
  "cheaper_places",
  "cheaper_hotel",
  "fewer_visits",
  "shorter_route",
  "exclude_places",
  "wider_search",
] as const;
export const revisionPlan = z.object({
  strategies: z.array(z.enum(strategies)),
  excludePlaceIds: z.array(z.string()),
  query: z.string().describe("다음 검색에 쓸 한국어 검색어"),
  explanation: z.string().describe("사용자에게 보여 줄 조정 방침 한 문장"),
});
export type RevisionPlan = z.infer<typeof revisionPlan>;
