import { z } from "zod";
import { categories, type Place } from "@/types";
import data from "@/data/jeju-places.json";

const money = z.number().int().min(0).max(1e8);
const time = z.iso.time({ precision: -1 });

// 교육 포인트: 외부 데이터(JSON)는 타입 단언 대신 런타임 스키마로 검증한다.
export const placeSchema: z.ZodType<Place> = z.strictObject({
  id: z.string().regex(/^[a-z]{3}-\d{3}$/),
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
});

export const places: Place[] = z.array(placeSchema).parse(data);
