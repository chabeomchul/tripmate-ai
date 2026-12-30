import { z } from "zod";
export const categories = [
  "attraction",
  "restaurant",
  "cafe",
  "activity",
  "indoor",
  "hotel",
] as const;
export type Category = (typeof categories)[number];
export type Place = {
  id: string;
  name: string;
  category: Category;
  region: string;
  description: string;
  tags: string[];
  address: string;
  latitude: number;
  longitude: number;
  adultPrice: number;
  childPrice: number;
  durationMinutes: number;
  openTime: string;
  closeTime: string;
  indoor: boolean;
  parking: boolean;
  rainAvailable: boolean;
  source: string;
  isSample: boolean;
  pricingType:
    | "PER_PERSON"
    | "PER_GROUP"
    | "PER_ROOM_PER_NIGHT"
    | "PER_VEHICLE_PER_DAY"
    | "FREE";
  basePrice: number;
  capacity: number;
  /** 공식 자료에 없어 분류별 기준으로 추정한 값. 화면에서 추정임을 알린다. */
  estimated?: ("price" | "hours" | "duration" | "conditions")[];
  /** 정기 휴무 요일(0=일요일). 날짜로 바꿀 수 있는 휴무만 넣는다. */
  closedWeekdays?: number[];
  /** 공식 자료의 이용 시간·요금·휴무 원문 */
  officialInfo?: { hours?: string; price?: string; closed?: string };
  phone?: string;
  /** 자료를 가져온 날짜(YYYY-MM-DD) */
  checkedAt?: string;
};
export const interests = [
  "자연경관",
  "맛집 탐방",
  "카페 투어",
  "액티비티",
  "휴양",
  "가족여행",
  "문화·역사",
  "쇼핑",
  "사진 명소",
] as const;
export const maxMoney = 1e9;
const money = z.number().int().min(0).max(maxMoney);
const time = z.iso.time({ precision: -1 });
export const preferences = z
  .object({
    destination: z.literal("제주도"),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    adults: z.number().int().min(1).max(30),
    children: z.number().int().min(0).max(30),
    budget: money.positive(),
    transportation: z.enum(["렌터카", "대중교통", "택시", "도보"]),
    interests: z.array(z.enum(interests)).min(1).max(9),
    travelStyle: z.enum(["여유롭게", "보통", "알차게"]),
    accommodation: z.string().max(50),
    notes: z.string().max(1000),
    arrival: time,
    departure: time,
    dayStart: time,
    dayEnd: time,
    buffer: z.number().int().min(0).max(240),
    startLocation: z.string().min(1).max(60),
    endLocation: z.string().min(1).max(60),
    hotelBooked: z.boolean(),
    transportBooked: z.boolean(),
    includeHotel: z.boolean(),
    includeTransport: z.boolean(),
    hotelPaid: money,
    transportPaid: money,
    etc: money,
  })
  .refine(
    (p) => days(p) >= 1 && days(p) <= 7 && p.dayStart < p.dayEnd,
    "여행은 1~7일, 하루 종료는 시작 이후로 지정하세요.",
  );
export type Preferences = z.infer<typeof preferences>;
export function days(p: { startDate: string; endDate: string }) {
  return (Date.parse(p.endDate) - Date.parse(p.startDate)) / 86400000 + 1;
}
export const defaults: Preferences = {
  destination: "제주도",
  startDate: "",
  endDate: "",
  adults: 2,
  children: 0,
  budget: 800000,
  transportation: "렌터카",
  interests: ["자연경관", "맛집 탐방"],
  travelStyle: "보통",
  accommodation: "",
  notes: "",
  arrival: "10:00",
  departure: "18:00",
  dayStart: "09:00",
  dayEnd: "20:00",
  buffer: 90,
  startLocation: "제주국제공항",
  endLocation: "제주국제공항",
  hotelBooked: false,
  transportBooked: false,
  includeHotel: true,
  includeTransport: true,
  hotelPaid: 0,
  transportPaid: 0,
  etc: 0,
};
export type Hit = {
  place: Place;
  text: string;
  similarity: number;
  score: number;
};
export type SearchOptions = {
  query: string;
  topK?: number;
  threshold?: number;
  category?: Category;
  indoorOnly?: boolean;
  rainOnly?: boolean;
  preferFree?: boolean;
  exclude?: string[];
  preferences?: Preferences;
};
export type SearchResult = {
  query: string;
  queries: string[];
  raw: Hit[];
  hits: Hit[];
  cacheHits: number;
  embedded: number;
  model: string;
};
export type Draft = {
  day: number;
  visits: { placeId: string; reason: string }[];
};
export type Visit = {
  place: Place;
  reason: string;
  arrival: string;
  departure: string;
  travelMinutes: number;
  cost: number;
};
export type Day = {
  day: number;
  date: string;
  visits: Visit[];
  endArrival: string;
  endTravelMinutes: number;
};
export type Budget = {
  accommodation: number;
  food: number;
  cafe: number;
  attraction: number;
  activity: number;
  transportation: number;
  etc: number;
  total: number;
  remaining: number;
  paid: number;
  outstanding: number;
  gross: number;
};
export type Log = {
  runId: string;
  nodeExecutionId: string;
  nodeName: string;
  status: "running" | "success" | "warning" | "error";
  startedAt: string;
  durationMs?: number;
  input?: unknown;
  output?: unknown;
  stateDiff?: unknown;
  retryCount: number;
  nextNode?: string;
  branchReason?: string;
  tokenUsage?: { input: number; output: number; total: number };
  tools?: unknown[];
  message?: string;
};
export type Trip = {
  threadId: string;
  runId: string;
  preferences: Preferences;
  userRequest: string;
  search: SearchResult;
  context: Place[];
  itinerary: Day[];
  previousItinerary: Day[];
  lockedPlaceIds: string[];
  hotel?: Place;
  budgetSummary: Budget;
  previousBudget?: Budget;
  validationErrors: string[];
  isValid: boolean;
  /** 변경에 실패해 이전의 유효한 일정을 그대로 돌려준 경우 true */
  restored: boolean;
  retryCount: number;
  executionLogs: Log[];
  finalResponse: string;
};
export const change = z
  .object({
    threadId: z.uuid(),
    message: z.string().max(1000),
    action: z.enum(["chat", "lock", "unlock", "delete", "replace"]),
    placeId: z.string().max(50).optional(),
  })
  .refine((v) => (v.action === "chat" ? !!v.message.trim() : !!v.placeId));
export type RequestInput =
  { preferences: Preferences } | z.infer<typeof change>;
export const nodes = [
  "parseRequest",
  "retrievePlaces",
  "rankPlaces",
  "generateItinerary",
  "buildSchedule",
  "calculateBudget",
  "validateItinerary",
  "reviseItinerary",
  "finalizeItinerary",
  "requestUserAdjustment",
];
