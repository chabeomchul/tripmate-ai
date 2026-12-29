import { Annotation } from "@langchain/langgraph";
import {
  days,
  type Budget,
  type Category,
  type Day,
  type Draft,
  type Place,
  type Preferences,
  type RequestInput,
  type SearchResult,
} from "@/types";

/** 대화가 이어지는 동안 유지되는 여행 조건 */
export type Constraints = {
  indoorDays: number[];
  rainDays: number[];
  lowCost: boolean;
  maxVisitsPerDay: number | null;
  excluded: string[];
  avoidCategories: Category[];
  wanted: Wanted[];
};
/**
 * day가 null이면 여행 전체에서, 아니면 그날에 count곳 이상 필요하다.
 * keyword가 있으면 그 소재의 장소만, 없으면 그 종류의 모든 장소를 센다.
 */
export type Wanted = {
  category: Category;
  day: number | null;
  count: number;
  keyword: string | null;
};
export type Replacement = {
  placeId: string;
  day: number;
  index: number;
  category: Category;
  indoor: boolean;
  maxCost: number | null;
  keyword: string | null;
};
/** 실패 원인으로 정한 다음 시도의 재조정 방침 */
export type Strategy = {
  causes: string[];
  preferFree: boolean;
  dropVisits: boolean;
  widerSearch: boolean;
  exclude: string[];
  query: string;
  explanation: string;
};
/** 사용자에게 마지막으로 확정해 보여 준 여행. 다음 요청은 항상 여기에서 출발한다. */
export type Committed = {
  preferences: Preferences;
  constraints: Constraints;
  locks: string[];
  search: SearchResult;
  context: Place[];
  itinerary: Day[];
  hotel: Place | null;
  budget: Budget;
  isValid: boolean;
};
export const noConstraints: Constraints = {
  indoorDays: [],
  rainDays: [],
  lowCost: false,
  maxVisitsPerDay: null,
  excluded: [],
  avoidCategories: [],
  wanted: [],
};
export const emptySearch: SearchResult = {
  query: "",
  queries: [],
  raw: [],
  hits: [],
  cacheHits: 0,
  embedded: 0,
  model: "",
};
// committed만 요청 사이에 이어지고, 나머지 작업 값은 parseRequest가 매번 초기화한다.
// 따라서 도중에 실패한 실행의 중간 값이 다음 요청에 섞이지 않는다.
export const TripState = Annotation.Root({
  input: Annotation<RequestInput>,
  committed: Annotation<Committed | null>,
  preferences: Annotation<Preferences>,
  constraints: Annotation<Constraints>,
  locks: Annotation<string[]>,
  replacements: Annotation<Replacement[]>,
  userRequest: Annotation<string>,
  notices: Annotation<string[]>,
  /** 이번 요청에서 실제로 받아들인 조건이 하나라도 있는지 여부 */
  applied: Annotation<boolean>,
  /** 이번 요청에서 변경할 수 있는 일차. 나머지 일차는 그대로 보존한다. */
  editDays: Annotation<number[]>,
  /** 일부 날만 바꾸는 요청인지 여부. 재조정에서도 숙소와 요청하지 않은 날을 지킨다. */
  partial: Annotation<boolean>,
  /** 후보 검색이나 재계획 없이 계산과 검증만 필요한 요청인지 여부 */
  needsPlanning: Annotation<boolean>,
  /** 일차별 목표 방문 수. 없는 일차는 현재 방문 수를 따른다. */
  targets: Annotation<Record<number, number>>,
  search: Annotation<SearchResult>,
  context: Annotation<Place[]>,
  draft: Annotation<Draft[]>,
  hotel: Annotation<Place | null>,
  itinerary: Annotation<Day[]>,
  scheduleErrors: Annotation<string[]>,
  budget: Annotation<Budget | null>,
  validationErrors: Annotation<string[]>,
  isValid: Annotation<boolean>,
  retryCount: Annotation<number>,
  strategy: Annotation<Strategy | null>,
  finalResponse: Annotation<string>,
});
export type State = typeof TripState.State;
export type Update = Partial<State>;

export function toDraft(itinerary: Day[]): Draft[] {
  return itinerary.map(({ day, visits }) => ({
    day,
    visits: visits.map((v) => ({ placeId: v.place.id, reason: v.reason })),
  }));
}
export function dayNumbers(p: Preferences) {
  return Array.from({ length: days(p) }, (_, i) => i + 1);
}
export function maxRetries() {
  const value = Number(process.env.MAX_RETRY_COUNT?.trim() || 2);
  return Number.isInteger(value) && value >= 0 ? Math.min(value, 5) : 2;
}
export function unique<T>(values: T[]) {
  return [...new Set(values)];
}
