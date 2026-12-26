import { readFileSync } from "node:fs";
import { z } from "zod";
import { categories, type Place } from "@/types";
import sample from "@/data/jeju-places.json";
import { hasTourPlaces, placeData, tourPlacesFile } from "@/lib/config";

const money = z.number().int().min(0).max(1e8);
const time = z.iso.time({ precision: -1 });
const original = z.string().min(1).max(2000).optional();

// 교육 포인트: 외부 데이터(JSON)는 타입 단언 대신 런타임 스키마로 검증한다.
export const placeSchema: z.ZodType<Place> = z.strictObject({
  // 예시 자료는 att-001, TourAPI 자료는 tour-<콘텐츠 번호>
  id: z.string().regex(/^([a-z]{3}-\d{3}|tour-\d{1,12})$/),
  name: z.string().min(1).max(60),
  category: z.enum(categories),
  region: z.string().min(1),
  description: z.string().min(1),
  tags: z.array(z.string().min(1)).min(1),
  address: z.string().startsWith("제주특별자치도"),
  // 제주도 범위를 벗어난 좌표는 입력 오류로 본다.
  latitude: z.number().min(33.1).max(34),
  longitude: z.number().min(126.1).max(127),
  adultPrice: money,
  childPrice: money,
  durationMinutes: z.number().int().min(15).max(480),
  openTime: time,
  closeTime: time,
  indoor: z.boolean(),
  parking: z.boolean(),
  rainAvailable: z.boolean(),
  source: z.string().min(1),
  isSample: z.boolean(),
  pricingType: z.enum(["PER_PERSON", "PER_GROUP", "PER_ROOM_PER_NIGHT", "PER_VEHICLE_PER_DAY", "FREE"]),
  basePrice: money,
  capacity: z.number().int().min(1).max(100),
  estimated: z.array(z.enum(["price", "hours", "duration", "conditions"])).optional(),
  // 거의 매일 쉬는 값은 휴무 문장을 잘못 읽은 것으로 본다.
  closedWeekdays: z.array(z.number().int().min(0).max(6)).min(1).max(5).optional(),
  officialInfo: z.strictObject({ hours: original, price: original, closed: original }).optional(),
  phone: z.string().regex(/^[\d-]{8,14}$/).optional(),
  checkedAt: z.iso.date().optional(),
}).refine((p) => p.isSample !== p.id.startsWith("tour-") && (p.isSample || !!p.checkedAt), {
  message: "예시 여부, id, 확인일이 서로 맞지 않습니다.",
});

/** 장소는 id로 찾고 이름으로 부르므로 둘 다 겹치면 안 된다. */
export function parsePlaces(data: unknown): Place[] {
  const list = z.array(placeSchema).min(1).parse(data);
  for (const key of ["id", "name"] as const)
    if (new Set(list.map((p) => p[key])).size < list.length)
      throw new Error(`장소 자료에 같은 ${key}가 있습니다.`);
  return list;
}
function load(): Place[] {
  if (placeData() === "sample") return parsePlaces(sample);
  // 틀린 설정이나 없는 자료는 config()가 요청을 거절하며 알린다. 예시 자료로 대신하지 않는다.
  if (placeData() === "unknown" || !hasTourPlaces) return [];
  try {
    return parsePlaces(JSON.parse(readFileSync(tourPlacesFile, "utf8")));
  } catch {
    throw new Error("src/data/tour-places.json의 형식이 올바르지 않습니다. pnpm places:update를 다시 실행하세요.");
  }
}
export const places: Place[] = load();
