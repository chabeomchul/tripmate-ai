import type { Category } from "@/types";

/**
 * TourAPI 분류체계(lclsSystm3)를 앱의 종류로 바꾸는 표.
 * 가격, 시간, 체류 시간, 실내·우천 여부는 공식 자료에 없을 때만 쓰는 추정값이다.
 * 표에 없거나 null인 분류는 이 앱의 하루 일정에 맞지 않아 받지 않는다.
 */
export type Kind = {
  category: Category;
  label: string;
  tags: string[];
  minutes: number;
  /** 성인·어린이 1인 요금. 숙소는 1박 객실 요금과 기준 인원 */
  price: [number, number];
  hours: [string, string];
  indoor: boolean;
  rain: boolean;
};
type Extra = Partial<Pick<Kind, "minutes" | "price" | "hours" | "indoor" | "rain">>;
const sight = (label: string, tags: string[], extra: Extra = {}): Kind => ({
  category: "attraction", label, tags, minutes: 60, price: [0, 0],
  hours: ["09:00", "17:00"], indoor: false, rain: false, ...extra,
});
const exhibit = (label: string, tags: string[], extra: Extra = {}): Kind => ({
  category: "indoor", label, tags: ["실내", "비오는날", ...tags], minutes: 60, price: [8000, 5000],
  hours: ["10:00", "17:00"], indoor: true, rain: true, ...extra,
});
const activity = (label: string, tags: string[], extra: Extra = {}): Kind => ({
  category: "activity", label, tags: ["액티비티", "체험", ...tags], minutes: 60, price: [25000, 20000],
  hours: ["10:00", "17:00"], indoor: false, rain: false, ...extra,
});
const food = (label: string, tags: string[], price: [number, number]): Kind => ({
  category: "restaurant", label, tags: ["맛집 탐방", ...tags], minutes: 60, price,
  hours: ["11:00", "20:00"], indoor: true, rain: true,
});
const cafe = (label: string, tags: string[]): Kind => ({
  category: "cafe", label, tags: ["카페 투어", ...tags], minutes: 60, price: [8000, 6000],
  hours: ["10:00", "18:00"], indoor: true, rain: true,
});
const hotel = (label: string, tags: string[], price: number, people: number): Kind => ({
  category: "hotel", label, tags: ["숙소", ...tags], minutes: 30, price: [price, people],
  hours: ["00:00", "23:59"], indoor: true, rain: true,
});
const nature = "자연경관";
const history = "문화·역사";
const water: Extra = { price: [40000, 30000] };

const table: Record<string, Kind | null> = {
  AC01: hotel("호텔", ["휴양"], 160000, 2),
  AC0201: hotel("콘도", ["휴양", "가족"], 180000, 4),
  AC0202: hotel("레지던스", ["가족"], 130000, 2),
  AC03: hotel("펜션·민박", ["가족"], 120000, 2),
  AC04: hotel("모텔", ["저비용"], 70000, 2),
  AC05: null, // 야영장·카라반은 레포츠(28)로 오지만 숙박 시설이라 체험으로 넣지 않는다.
  AC06: hotel("호스텔·게스트하우스", ["저비용"], 70000, 2),
  VE0502: hotel("리조트", ["휴양", "가족"], 220000, 4),

  FD01: food("한식당", ["한식"], [15000, 10000]),
  FD02: food("외국 음식점", [], [17000, 12000]),
  FD0201: food("중식당", ["중식"], [13000, 10000]),
  FD0202: food("일식당", ["일식"], [18000, 13000]),
  FD0203: food("양식당", ["양식"], [20000, 14000]),
  FD03: food("간편 음식점", [], [10000, 8000]),
  FD0301: cafe("베이커리", ["베이커리"]),
  FD0304: food("분식집", ["분식"], [9000, 7000]),
  FD0305: null, // 이동 음식은 위치가 바뀐다.
  FD05: cafe("카페", ["커피"]),
  FD0502: cafe("찻집", ["차"]),

  EX01: activity("전통문화 체험", [history]),
  EX02: activity("공예 체험", ["공예", "가족", "실내", "비오는날"], { indoor: true, rain: true }),
  EX03: activity("농어촌 체험", ["가족", "농어촌"], { price: [15000, 12000] }),
  EX0302: activity("목장 체험", ["가족", "목장", "동물"], { price: [15000, 12000] }),
  EX0501: activity("온천·스파", ["휴양", "실내", "비오는날"], { minutes: 90, indoor: true, rain: true }),
  EX0701: activity("유람선·잠수함", ["바다", "유람선"], { minutes: 90, ...water }),
  EX0702: activity("체험 시설", ["가족"]),

  LS0101: activity("인라인", ["인라인"]),
  LS0102: activity("자전거", ["자전거"], { price: [15000, 12000] }),
  LS0103: activity("카트", ["카트", "레이싱"]),
  LS0107: activity("승마", ["승마", "목장"], { price: [30000, 25000] }),
  LS0110: activity("썰매장", ["썰매", "가족"], { price: [15000, 15000] }),
  LS0112: activity("사격장", ["사격"]),
  LS0113: activity("암벽등반", ["클라이밍"]),
  LS0114: activity("서바이벌 게임", ["서바이벌"]),
  LS0115: activity("ATV", ["ATV"], { price: [35000, 30000] }),
  LS0119: activity("레저 스포츠", []),
  LS02: activity("수상 레저", ["바다"], { minutes: 90, ...water }),
  LS0202: activity("카약", ["바다", "카약"], { price: [20000, 15000] }),
  LS0203: activity("요트", ["바다", "요트"], { minutes: 90, price: [50000, 40000] }),
  LS0204: activity("스노클링·다이빙", ["바다", "다이빙"], { minutes: 120, price: [60000, 50000] }),
  LS0205: null,
  LS0206: null, // 낚시터는 장비 없이 한 시간 들르는 체험이 아니다.
  LS0207: null,
  LS0303: activity("패러글라이딩", ["패러글라이딩"], { price: [100000, 100000] }),
  LS0304: activity("열기구", ["열기구"], { price: [150000, 120000] }),
  LS04: activity("복합 레저", ["가족"]),

  NA: sight("자연 명소", [nature]),
  NA0101: sight("산·오름", [nature, "오름"], { minutes: 90 }),
  NA0102: sight("숲", [nature, "숲", "산책", "휴양"], { minutes: 90 }),
  NA0103: sight("폭포", [nature, "폭포"], { price: [2000, 1000] }),
  NA0105: null,
  NA0205: null, // 섬은 배 시간을 계산할 수 없다.
  NA0207: sight("항구·포구", [nature, "바다", "산책"]),
  NA0208: sight("해안 절경", [nature, "바다", "사진 명소"]),
  NA0209: sight("해변", [nature, "바다", "해변", "사진 명소"]),
  NA0301: sight("동굴", [nature, "동굴"], { price: [4000, 2000], rain: true }),
  NA0401: sight("국립공원", [nature, "등산"], { minutes: 180 }),
  NA0406: sight("자연휴양림", [nature, "숲", "휴양", "산책"], { minutes: 90, price: [1000, 600] }),
  NA0407: sight("수목원·정원", [nature, "정원", "산책", "가족"], { minutes: 90, price: [8000, 5000] }),
  HS: sight("역사 유적", [history], { minutes: 40 }),
  HS0106: sight("민속마을", [history, "가족"], { minutes: 90 }),
  HS03: sight("종교 명소", [history], { minutes: 40 }),
  SH0602: sight("상설시장", ["쇼핑", "시장", "맛집 탐방"], { rain: true }),

  VE01: sight("랜드마크", ["사진 명소"], { minutes: 40 }),
  VE0201: sight("테마파크", ["가족", "어린이"], { minutes: 90, price: [13000, 10000] }),
  VE0202: activity("워터파크", ["가족", "물놀이"], { minutes: 150, price: [35000, 28000] }),
  VE0203: sight("동물원", ["가족", "어린이", "동물"], { minutes: 90, price: [15000, 12000] }),
  VE0204: exhibit("수족관", ["가족", "어린이", "수족관"], { minutes: 90, price: [40000, 35000] }),
  VE0205: exhibit("천문대", ["가족", "과학"]),
  VE03: sight("공원", ["산책", "휴양"]),
  VE0401: sight("문화거리", ["산책", "사진 명소"]),
  VE0402: sight("마을 관광지", ["산책", history]),
  VE0701: exhibit("박물관", ["박물관", history]),
  VE0702: exhibit("기념관", [history], { price: [3000, 2000] }),
  VE0703: exhibit("전시관", ["전시", "예술"]),
  VE0705: exhibit("과학관", ["과학", "가족", "어린이"]),
  VE0706: exhibit("미술관", ["미술관", "예술"]),
};

/** 장소가 아니라 몇 시간씩 걷는 길이다. */
const trail = /올레|둘레길|트레킹|\d\s*코스/;
const museum = /박물관|미술관|기념관|전시관|과학관|뮤지엄/;
export function kindOf(code: string, title: string): Kind | null {
  if (trail.test(title) && !/^(FD|AC|SH)/.test(code)) return null;
  // "소암기념관"처럼 건물(VE01)로 분류된 전시 시설은 이름을 따른다.
  if (/^VE01/.test(code) && museum.test(title)) return table.VE0702;
  for (let length = 6; length >= 2; length -= 2) {
    const kind = table[code.slice(0, length)];
    if (kind !== undefined) return code.length >= length ? kind : null;
  }
  return null;
}
