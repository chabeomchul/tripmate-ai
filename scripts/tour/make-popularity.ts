// 비짓제주 인기점수를 TourAPI 콘텐츠 번호에 붙인다. 원본 CSV는 저장소에 넣지 않는다.
// 사용: tsx scripts/tour/make-popularity.ts <전체 콘텐츠 CSV> <TourAPI 목록 폴더(.cache/tour)>
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { distance } from "@/lib/engine";
import type { Item } from "./client";
import { contentTypes } from "./collect";
import { nameOf } from "./convert";

/** 쉼표·줄바꿈이 든 따옴표 칸을 읽는 CSV 해석 */
function parseCsv(text: string) {
  const rows: string[][] = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1)!.push(quoted?.replaceAll('""', '"') ?? plain);
    if (end !== ",") rows.push([]);
  }
  const [head, ...body] = rows.filter((r) => r.length > 1);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

const key = (s: string) =>
  s.replace(/\[[^\]]*\]|\([^)]*\)/g, "").toLowerCase().replace(/해수욕장/g, "해변").replace(/앤드|앤|&/g, "").replace(/[^0-9a-z가-힣]/g, "");
/**
 * 한 곳을 부르는 이름들. 앞에 붙인 지역 이름을 뗀 것("제주 서귀포 산방산")과
 * 괄호 안의 다른 이름("월정리해변(월정리해수욕장)", "군산(군산오름,코메오름)")도 본다.
 */
const names = (s: string) => {
  const bare = s.replace(/\[[^\]]*\]/g, "").trim().replace(/^((제주특별자치도|제주시|제주|서귀포시|서귀포)\s+)+/, "");
  const others = [...s.matchAll(/\(([^)]*)\)/g)].flatMap((m) => m[1].split(",")).filter((n) => /해수욕장|해변|오름$/.test(n.trim()));
  return [...new Set([s, bare, ...others].map(key))].filter(Boolean);
};
/** 띄어 쓴 낱말의 순서만 다른 이름("하영 흑돼지구이집")을 잇는 데 쓴다. */
const words = (s: string) => s.split(/\s+/).map(key).sort().join(" ");
/** 산·해변 이름으로 시작하는 가게·시설("산방산랜드")은 그곳이 아니다. */
const natural = /(산|오름|봉|폭포|해변)$/;
/** 지점·"제주" 표기 차이를 지운 이름 */
const stem = (s: string) => key(s).replace(/^제주(특별자치도)?|(제주)?(점|본점)$/g, "");
/** 도로명+번호 또는 리·동+번지 */
const address = (s: string) =>
  [...(s ?? "").replace(/\(.*?\)/g, "").matchAll(/([가-힣0-9]+(?:로|길|리|동))\s*(\d+(?:-\d+)?)(?![\d번])/g)].at(-1)?.slice(1).join(" ");
/** 비짓제주 분류와 이어 붙일 수 있는 TourAPI 콘텐츠 종류 */
const types: Record<string, string[]> = {
  관광지: ["12", "14", "28"], 음식점: ["39"], 숙박: ["32"], 쇼핑: ["38"],
};
const closedMark = /폐업|휴업|휴관|폐점|폐관|(운영|영업)\s*(중단|종료)|임시\s*(휴|폐)/;

/**
 * 규칙으로 잇지 못하는 같은 곳: TourAPI 콘텐츠 번호 → [비짓제주 이름, 이유].
 * 이름과 위치를 직접 확인한 것만 넣는다.
 */
export const manualLinks: Record<string, [name: string, reason: string]> = {
  "129699": ["금악오름(왕매)", "금오름과 금악오름은 같은 오름의 두 이름"],
  "129619": ["협재굴(한림공원)", "협재동굴과 협재굴은 같은 동굴"],
  "127053": ["주상절리대(중문대포해안)", "대포주상절리의 다른 이름"],
  "127635": ["한라산국립공원", "TourAPI의 '한라산'이 국립공원 대표 항목"],
  "759595": ["제주특별자치도 도립미술관", "'도립' 표기 차이, 같은 주소"],
  "2763726": ["제주조천스위스마을", "읍 이름만 덧붙음, 같은 주소"],
  "2704456": ["노리매 테마파크", "노리매공원, 같은 주소"],
  "3061637": ["렛츠런팜제주", "'제주'만 덧붙음, 같은 목장"],
  "2709579": ["위미리 동백나무군락", "'리'만 덧붙음, 100m"],
  "2894043": ["이니스프리제주하우스", "TourAPI는 쇼핑으로 분류, 같은 주소"],
  "2503694": ["제주맥주 양조장", "TourAPI는 관광지로 분류, 같은 주소"],
  "2469467": ["맥파이 브루어리", "TourAPI는 관광지로 분류, 같은 주소"],
  "4139039": ["고마워토토 아뜰리에", "토토아뜰리에, 10m"],
  "2852379": ["민경이네어등포해녀촌", "간판 표기 차이, 같은 주소"],
  "127520": ["제주추사관", "추사 유배지 안의 기념관, 같은 주소"],
  "2767627": ["새섬", "새섬공원은 새섬 전체"],
  "1993734": ["녹산로유채꽃길", "같은 유채꽃 도로"],
};

export function match(tour: Item[], rows: Record<string, string>[]) {
  const visit = rows
    .filter((r) => r["언어"] === "국문" && r["공개여부"] === "y" && r["웹사용여부"] === "y" && types[r["콘텐츠분류"]])
    .map((r) => ({
      name: r["제목"], types: types[r["콘텐츠분류"]], score: Number(r["인기점수"]) || 0,
      point: { latitude: Number(r["위도"]) || 0, longitude: Number(r["경도"]) || 0 },
      addresses: [address(r["도로명주소"]), address(r["지번주소"])].filter(Boolean),
    }));
  const named = new Map<string, number>();
  const listed = new Map(visit.map((row) => [row.name, row]));
  for (const row of visit) named.set(key(row.name), (named.get(key(row.name)) ?? 0) + 1);
  const scores: Record<string, number> = {};
  const closed: string[] = [];
  for (const item of tour) {
    const name = nameOf(item);
    const xs = names(name);
    const sx = stem(name);
    const point = { latitude: Number(item.mapy), longitude: Number(item.mapx) };
    let best: { rank: number; far: number; row: (typeof visit)[number] } | undefined;
    for (const row of visit) {
      if (!row.types.includes(item.contenttypeid)) continue;
      const ys = names(row.name);
      const far = row.point.latitude ? distance(point, row.point) : Infinity;
      const same = row.addresses.includes(address(item.addr1)!);
      // 음식점·숙소는 같은 이름의 다른 가게가 많아 가까워야 한다. 명소는 넓어서 좌표가 벌어지므로,
      // 이름이 하나뿐이면 더 멀어도 같은 곳으로 본다.
      const shop = item.contenttypeid === "39" || item.contenttypeid === "32";
      const reach = shop ? 0.3 : named.get(key(row.name)) === 1 ? 10 : 1;
      const rank =
        xs.some((x) => ys.includes(x)) && (same || far < reach) ? 1
        : (sx && sx === stem(row.name) && (same || far < 0.3)) || (same && words(name) === words(row.name)) ? 2
        // 같은 주소면 "봄날"과 "봄날카페"처럼 두 글자 이름도 잇는다.
        : (same || far < 0.15) && xs.some((x) => ys.some((y) =>
          Math.min(x.length, y.length) >= (same ? 2 : 3) && (x.includes(y) || y.includes(x))
          // 상가·시장 안의 가게가 상가·시장 자체에 붙지 않게 한다.
          && !(x !== y && ((x.includes(y) && /(상가|시장)$/.test(y)) || (x.startsWith(y) && natural.test(y)))))) ? 3
        : 0;
      if (rank && (!best || rank < best.rank || (rank === best.rank && far < best.far))) best = { rank, far, row };
    }
    const row = listed.get(manualLinks[item.contentid]?.[0]) ?? best?.row;
    if (!row) continue;
    if (row.score) scores[item.contentid] = row.score;
    if (closedMark.test(row.name)) closed.push(item.contentid);
  }
  return { scores, closed: closed.sort() };
}

if (process.argv[2]) {
  const [csv, cache] = process.argv.slice(2);
  const tour = contentTypes.flatMap(
    (t) => (JSON.parse(readFileSync(path.join(cache, `list-${t}.json`), "utf8")) as { items: Item[] }).items,
  ).filter((i) => i.contentid);
  const result = match(tour, parseCsv(new TextDecoder("euc-kr").decode(readFileSync(csv))));
  writeFileSync(
    path.join(__dirname, "popularity.json"),
    JSON.stringify({
      source: "제주관광공사 제주관광정보시스템(VISIT JEJU) 콘텐츠, 공공데이터포털 15049999",
      asOf: "2026-03",
      license: "이용허락범위 제한 없음",
      ...result,
    }) + "\n",
  );
  console.log(`TourAPI ${tour.length}곳 중 인기점수 ${Object.keys(result.scores).length}곳, 운영중단 표시 ${result.closed.length}곳`);
}
