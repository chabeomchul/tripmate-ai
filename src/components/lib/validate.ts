import { days, preferences, type Preferences } from "@/types";

export type FieldErrors = Partial<Record<keyof Preferences | "form", string>>;

const messages: FieldErrors = {
  startDate: "가는 날을 선택하세요.",
  endDate: "오는 날을 선택하세요.",
  adults: "성인은 1~30명으로 입력하세요.",
  children: "어린이는 0~30명으로 입력하세요.",
  budget: "총예산은 1원 이상 10억 원 이하로 입력하세요.",
  interests: "관심사를 하나 이상 고르세요.",
  startLocation: "출발 장소를 입력하세요.",
  endLocation: "도착 장소를 입력하세요.",
  arrival: "제주 도착 시각을 입력하세요.",
  departure: "제주 출발 시각을 입력하세요.",
  dayStart: "하루 시작 시각을 입력하세요.",
  dayEnd: "하루 종료 시각을 입력하세요.",
  buffer: "여유 시간은 0~240분으로 입력하세요.",
  hotelPaid: "숙소 결제 금액을 확인하세요.",
  transportPaid: "교통 결제 금액을 확인하세요.",
  etc: "예비비를 확인하세요.",
  notes: "요청사항은 1,000자까지 쓸 수 있습니다.",
  accommodation: "숙소 정보는 50자까지 쓸 수 있습니다.",
};

/** 서버와 같은 Zod 스키마로 먼저 검사해 고칠 필드를 바로 알려 준다. */
export function validatePreferences(p: Preferences): FieldErrors {
  const result = preferences.safeParse(p);
  if (result.success) return {};
  const errors: FieldErrors = {};
  for (const issue of result.error.issues) {
    const key = issue.path[0] as keyof Preferences | undefined;
    if (key) errors[key] ??= messages[key] ?? "입력값을 확인하세요.";
  }
  const n = days(p);
  if (p.startDate && p.endDate && !(n >= 1 && n <= 7))
    errors.endDate = "여행 기간은 1~7일이어야 합니다.";
  if (p.dayStart && p.dayEnd && p.dayStart >= p.dayEnd)
    errors.dayEnd = "하루 종료는 시작보다 늦어야 합니다.";
  if (!Object.keys(errors).length) errors.form = "여행 조건을 확인하세요.";
  return errors;
}
