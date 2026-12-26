// 교육용 테스트 픽스처: 실제 지식 데이터와 무관한 가상의 장소를 만든다.
import { defaults, type Place, type Preferences } from "../src/types";

export function place(id: string, over: Partial<Place> = {}): Place {
  return {
    id,
    name: "장소 " + id,
    category: "attraction",
    region: "제주시",
    description: "테스트 장소",
    tags: [],
    address: "제주",
    latitude: 33.5113,
    longitude: 126.493,
    adultPrice: 10000,
    childPrice: 5000,
    durationMinutes: 60,
    openTime: "09:00",
    closeTime: "20:00",
    indoor: false,
    parking: true,
    rainAvailable: false,
    source: "test",
    isSample: true,
    pricingType: "PER_PERSON",
    basePrice: 0,
    capacity: 4,
    ...over,
  };
}

/** 시연 기본 조건: 성인 2, 중학생 1, 렌터카, 80만원, 2박 3일 */
export function family(over: Partial<Preferences> = {}): Preferences {
  return {
    ...defaults,
    startDate: "2027-01-15",
    endDate: "2027-01-17",
    adults: 2,
    children: 1,
    budget: 800000,
    ...over,
  };
}
