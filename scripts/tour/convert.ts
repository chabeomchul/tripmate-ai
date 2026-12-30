import { distance } from "@/lib/engine";
import type { Place } from "@/types";
import type { Item } from "./client";
import { kindOf, type Kind } from "./kinds";
import { clean, closedDays, parseHours, parseMinutes, parsePrice } from "./text";

/** 장소 한 곳에 대해 받은 공식 자료. common은 최종 후보만 받으므로 없을 수 있다. */
export type Raw = {
  list: Item;
  intro?: Item;
  info?: Item[];
  common?: Item;
  checkedAt: string;
};
export type Converted =
  | { place: Place; quality: number }
  | { drop: string };

/** 지역 이름과 중심 좌표. 주소와 좌표가 크게 어긋나는 자료를 거르는 데도 쓴다. */
const regions: Record<string, [number, number]> = {
  애월: [33.45, 126.35], 한림: [33.4, 126.26], 한경: [33.33, 126.2],
  구좌: [33.52, 126.8], 조천: [33.5, 126.67], 우도: [33.505, 126.955],
  대정: [33.24, 126.25], 안덕: [33.27, 126.35], 남원: [33.3, 126.7],
  표선: [33.35, 126.8], 성산: [33.42, 126.89], 중문: [33.26, 126.42],
  제주시: [33.47, 126.53], 서귀포: [33.27, 126.55],
};
export function regionOf(address: string) {
  const town = address.match(/([가-힣]+)[읍면]\s/)?.[1];
  if (town && regions[town]) return town;
  if (town) return null;
  if (/(중문|색달|대포|회수|하원|상예|하예)동|중문관광로/.test(address)) return "중문";
  if (address.includes("서귀포시")) return "서귀포";
  return address.includes("제주시") ? "제주시" : null;
}
/** 배나 비행기로만 갈 수 있어 육로 이동 시간을 계산할 수 없는 섬 */
const island = /우도면|추자면|가파리|가파로|마라리|마라로/;
const closedDown =
  /폐업|폐점|폐관|임시\s*(휴업|휴관|휴무|휴장|폐쇄)|잠정|(영업|운영)\s*(종료|중단)(?!\s*(시간|시각|\d|:))|무기한|전면\s*통제|휴업\s*중|철거/;
const closedNow = /현재[^.\n]{0,25}(폐업|휴업|휴관|(운영|영업)(하지\s*않|을?\s*(중단|종료)))|임시\s*(휴업|휴관)/;

/** 목록만 보고 받을 수 있는 곳인지 정한다. 문제가 있으면 이유를 돌려준다. */
export function listProblem(item: Item): string | null {
  const title = nameOf(item);
  if (item.showflag === "0") return "비공개";
  // "휴관"은 휴무일 안내에도 쓰이므로 이름에 적힌 경우만 문 닫은 곳으로 본다.
  if (closedDown.test(title) || /휴관|(운영|영업)\s*중단/.test(title)) return "폐업·휴업 표시";
  if (!/^\d{1,12}$/.test(item.contentid ?? "") || !title || title.length > 60) return "이름·번호 오류";
  if (!kindOf(item.lclsSystm3 ?? "", title)) return "일정에 맞지 않는 분류";
  const address = clean(item.addr1);
  const region = regionOf(address);
  if (!address.startsWith("제주특별자치도") || !region) return "주소 오류";
  if (island.test(address)) return "배로만 가는 섬";
  const point = { latitude: Number(item.mapy), longitude: Number(item.mapx) };
  const [latitude, longitude] = regions[region];
  if (
    !(point.latitude >= 33.1 && point.latitude <= 33.6) ||
    !(point.longitude >= 126.1 && point.longitude <= 127) ||
    distance(point, { latitude, longitude }) > 20
  )
    return "좌표 오류";
  return null;
}
export const nameOf = (item: Item) =>
  clean(item.title)
    .replace(/\s*[[(](한국관광\s*품질인증|korea\s*quality)[^\])]*[\])]/gi, "")
    .replace(/\s+/g, " ")
    .trim();

/** 소개 문장에 이 말이 있을 때만 태그로 옮긴다. 태그에는 외부 문장을 그대로 넣지 않는다. */
const topics = [
  "흑돼지", "고기국수", "해장국", "갈치", "전복", "보말", "성게", "물회", "회", "국밥", "갈비",
  "몸국", "해물", "돈가스", "파스타", "피자", "햄버거", "디저트", "빵", "케이크", "녹차", "감귤",
];
const spots = ["바다", "오름", "숲", "정원", "동백", "수국", "유채", "미디어아트", "카트", "승마", "요트", "잠수함", "레일바이크", "카약", "루지", "짚라인"];

const field = (item: Item | undefined, ...names: string[]) =>
  names.map((n) => clean(item?.[n])).find(Boolean) ?? "";
const phone = (text: string) =>
  text.match(/(?<!\d)(0\d{1,3}-\d{3,4}-\d{4}|1\d{3}-\d{4})(?!\d)/)?.[1];
const won = (n: number) => n.toLocaleString("ko-KR") + "원";

/** 객실 요금. 0원은 "정보 없음"이라는 뜻이므로 쓰지 않는다. */
function roomPrice(info: Item[]) {
  const seasons = [
    ["비수기 주중", "roomoffseasonminfee1"], ["비수기 주말", "roomoffseasonminfee2"],
    ["성수기 주중", "roompeakseasonminfee1"], ["성수기 주말", "roompeakseasonminfee2"],
  ] as const;
  const rooms = info.flatMap((room) => {
    const fees = seasons
      .map(([label, name]) => ({ label, fee: Number(clean(room[name]).replace(/[,원\s]/g, "")) }))
      .filter(({ fee }) => fee >= 10000 && fee <= 5000000);
    if (!fees.length) return [];
    const people = Number(clean(room.roombasecount)) || 0;
    return [{ title: clean(room.roomtitle) || "객실", fees, people, top: Math.max(...fees.map((f) => f.fee)) }];
  });
  if (!rooms.length) return null;
  // 여행 시기를 모르므로 가장 싼 객실의 가장 비싼 시기 요금으로 잡아 예산이 모자라지 않게 한다.
  const room = rooms.sort((a, b) => a.top - b.top)[0];
  return {
    fee: room.top,
    people: room.people,
    exact: room.people > 0 && room.fees.length === 4 && room.fees.every((f) => f.fee === room.top),
    text: `${room.title}${room.people ? ` (기준 ${room.people}인)` : ""}: ${room.fees.map((f) => `${f.label} ${won(f.fee)}`).join(" / ")}`,
  };
}
function feeText(intro: Item | undefined, info: Item[]) {
  const direct = field(intro, "usefee", "usefeeleports");
  const listed = info
    .filter(({ infoname }) => {
      const name = clean(infoname).replace(/\s/g, "");
      return /입장료|관람료|이용료|이용요금|체험료|시설이용/.test(name) && !/주차|대관|예약|가능/.test(name);
    })
    .map((i) => clean(i.infotext));
  return [direct, ...listed].filter(Boolean).join("\n");
}
function describePlace(kind: Kind, region: string, overview: string, menus: string) {
  // 문장 중간에서 끊지 않도록 160자 안에 들어오는 문장까지만 쓴다.
  const text = overview.replace(/\s+/g, " ");
  let summary = "";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if ((summary + " " + sentence).length > 160) break;
    summary = (summary + " " + sentence).trim();
  }
  return [
    summary || (text ? text.slice(0, 157) + "…" : `${region} 지역의 ${kind.label}입니다.`),
    menus ? `주요 메뉴: ${menus.slice(0, 80)}` : "",
  ].filter(Boolean).join(" ");
}

/** 공식 자료 한 곳을 Place로 바꾼다. 공식 자료에 없는 값은 분류별 추정값을 쓰고 estimated에 적는다. */
export function convert({ list, intro, info = [], common, checkedAt }: Raw): Converted {
  const problem = listProblem(list);
  if (problem) return { drop: problem };
  const name = nameOf(list);
  const kind = kindOf(list.lclsSystm3, name)!;
  const isHotel = kind.category === "hotel";
  const address = clean(list.addr1);
  const region = regionOf(address)!;
  const estimated = new Set<NonNullable<Place["estimated"]>[number]>(["conditions"]);

  const rest = field(intro, "restdate", "restdateculture", "restdateleports", "restdateshopping", "restdatefood");
  const hoursText = isHotel
    ? [["입실", "checkintime"], ["퇴실", "checkouttime"]]
        .map(([label, key]) => [label, field(intro, key)])
        .filter(([, v]) => v)
        .map(([label, v]) => `${label} ${v}`)
        .join(" / ")
    : field(intro, "usetime", "usetimeculture", "usetimeleports", "opentime", "opentimefood");
  const season = field(intro, "useseason", "openperiod");
  const overview = clean(common?.overview);
  if (closedDown.test(rest) || closedDown.test(hoursText) || closedNow.test(overview))
    return { drop: "폐업·휴업 표시" };
  if (!isHotel && /입실|퇴실/.test(hoursText)) return { drop: "숙박 시설" };
  if (season && !/연중|사계절|상시|1월\s*~\s*12월/.test(season) && /\d\s*월|여름|겨울|봄|가을/.test(season))
    return { drop: "일부 계절만 운영" };

  const spend = parseMinutes(field(intro, "spendtime"));
  let durationMinutes = spend ?? (/한라산/.test(name) && kind.category === "attraction" ? 180 : kind.minutes);
  if (!spend) estimated.add("duration");
  const hours = isHotel ? null : parseHours(hoursText, durationMinutes);
  if (hours?.seasonal) return { drop: "일부 계절만 운영" };
  if (!hours || hours.estimated) estimated.add("hours");
  if (hours && hours.minutes < durationMinutes) {
    durationMinutes = Math.floor(hours.minutes / 5) * 5;
    estimated.add("duration");
  }
  const closedWeekdays = [...new Set([...closedDays(rest), ...(hours?.closed ?? [])])].sort();
  if (closedWeekdays.length > 5) return { drop: "운영 요일 해석 불가" };

  const [first, second] = kind.price;
  let price: Pick<Place, "adultPrice" | "childPrice" | "basePrice" | "capacity" | "pricingType">;
  let priceText = "";
  let priced = false;
  if (isHotel) {
    const room = roomPrice(info);
    priceText = room?.text ?? "";
    priced = !!room;
    if (!room?.exact) estimated.add("price");
    price = {
      adultPrice: 0, childPrice: 0, basePrice: room?.fee ?? first,
      capacity: Math.min(20, room?.people || second), pricingType: "PER_ROOM_PER_NIGHT",
    };
  } else {
    priceText = feeText(intro, info);
    const fee = parsePrice(priceText);
    priced = !!fee;
    if (!fee || fee.estimated) estimated.add("price");
    const adultPrice = fee?.adult ?? first;
    price = {
      adultPrice, childPrice: fee?.child ?? second, basePrice: adultPrice, capacity: 1,
      // 무료라고 적힌 곳만 FREE다. 모르는 곳은 0원으로 어림해도 "무료"라고 말하지 않는다.
      pricingType: fee && !fee.adult && !fee.child ? "FREE" : "PER_PERSON",
    };
  }

  const menus = [...new Set([field(intro, "firstmenu"), field(intro, "treatmenu")].join(",").split(/[,/\n]/).map((m) => m.trim()).filter(Boolean))].join(", ");
  const isFood = kind.category === "restaurant" || kind.category === "cafe";
  const text = `${name} ${menus}`;
  const found = isFood
    ? topics.filter((t) => (t === "회" ? /회(?!관|사|원)|횟집/.test(text) : text.includes(t)))
    : isHotel ? [] : spots.filter((t) => name.includes(t) || (t === "바다" && overview.includes(t)));
  const tags = [...new Set([
    ...kind.tags, ...found.slice(0, 5), ...(price.pricingType === "FREE" ? ["무료"] : []),
  ])];
  const parking = field(intro, "parking", "parkingculture", "parkingleports", "parkinglodging", "parkingshopping", "parkingfood");
  const contact = phone(field(common, "tel")) ??
    phone(Object.entries(intro ?? {})
      .filter(([k, v]) => k.startsWith("infocenter") && !/관광\s*정보\s*센터/.test(v))
      .map(([, v]) => clean(v)).join(" "));
  const modified = list.modifiedtime?.match(/^(\d{4})(\d{2})(\d{2})/);
  const official = Object.fromEntries(
    Object.entries({ hours: hoursText || season, price: priceText, closed: rest })
      .filter(([, v]) => v).map(([k, v]) => [k, v.slice(0, 2000)]),
  );
  const place: Place = {
    id: "tour-" + list.contentid,
    name,
    category: kind.category,
    region,
    description: describePlace(kind, region, overview, isFood ? menus : ""),
    tags,
    address,
    latitude: Number(Number(list.mapy).toFixed(6)),
    longitude: Number(Number(list.mapx).toFixed(6)),
    ...price,
    durationMinutes,
    openTime: hours?.open ?? kind.hours[0],
    closeTime: hours?.close ?? kind.hours[1],
    indoor: kind.indoor,
    parking: /가능|있음|무료/.test(parking) && !/불가/.test(parking),
    rainAvailable: kind.rain,
    source: `한국관광공사 TourAPI 국문 관광정보${modified ? `(자료 수정일 ${modified.slice(1).join("-")})` : ""}, ${checkedAt} 확인`,
    isSample: false,
    estimated: [...estimated],
    ...(closedWeekdays.length && { closedWeekdays }),
    ...(Object.keys(official).length && { officialInfo: official }),
    ...(contact && { phone: contact }),
    checkedAt,
  };
  // 정보가 충실할수록 높다. 일정의 정확도를 좌우하는 시간, 휴무, 요금을 가장 크게 본다.
  const quality =
    (hours ? (hours.estimated ? 1 : 2) : isHotel && hoursText ? 1 : 0) +
    (rest ? 1 : 0) + (priced ? (estimated.has("price") ? 1 : 1.5) : 0) + (menus ? 0.5 : 0) +
    (contact ? 0.5 : 0) + (parking ? 0.25 : 0) + (list.firstimage ? 0.5 : 0);
  return { place, quality };
}
