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
/** 괄호 안에 다른 이름을 적는 경우가 있어 둘 다 본다. 예: 월정리해변(월정리해수욕장) */
const names = (s: string) => [...new Set([key(s), key(s.match(/\(([^)]*해[^)]*)\)/)?.[1] ?? "")])].filter(Boolean);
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

export function match(tour: Item[], rows: Record<string, string>[]) {
  const visit = rows
    .filter((r) => r["언어"] === "국문" && r["공개여부"] === "y" && r["웹사용여부"] === "y" && types[r["콘텐츠분류"]])
    .map((r) => ({
      name: r["제목"], types: types[r["콘텐츠분류"]], score: Number(r["인기점수"]) || 0,
      point: { latitude: Number(r["위도"]) || 0, longitude: Number(r["경도"]) || 0 },
      addresses: [address(r["도로명주소"]), address(r["지번주소"])].filter(Boolean),
    }));
  const named = new Map<string, number>();
  for (const row of visit) named.set(key(row.name), (named.get(key(row.name)) ?? 0) + 1);
  const scores: Record<string, number> = {};
  const closed: string[] = [];
  for (const item of tour) {
    const name = nameOf(item);
    const sx = stem(name);
    const point = { latitude: Number(item.mapy), longitude: Number(item.mapx) };
    let best: { rank: number; far: number; row: (typeof visit)[number] } | undefined;
    for (const row of visit) {
      if (!row.types.includes(item.contenttypeid)) continue;
      const y = key(row.name);
      const x = names(name).find((n) => n === y) ?? key(name);
      if (!x || !y) continue;
      const far = row.point.latitude ? distance(point, row.point) : Infinity;
      const same = row.addresses.includes(address(item.addr1)!);
      // 음식점·숙소는 같은 이름의 다른 가게가 많아 가까워야 한다. 명소는 넓어서 좌표가 벌어지므로,
      // 이름이 하나뿐이면 더 멀어도 같은 곳으로 본다.
      const shop = item.contenttypeid === "39" || item.contenttypeid === "32";
      const reach = shop ? 0.3 : named.get(y) === 1 ? 10 : 1;
      const rank =
        x === y && (same || far < reach) ? 1
        : sx === stem(row.name) && (same || far < 0.3) ? 2
        // 같은 주소면 "봄날"과 "봄날카페"처럼 두 글자 이름도 잇는다.
        : Math.min(x.length, y.length) >= (same ? 2 : 3) && (x.includes(y) || y.includes(x)) && (same || far < 0.15)
          // 상가·시장 안의 가게가 상가·시장 자체에 붙지 않게 한다.
          && !(x.includes(y) && /(상가|시장)$/.test(y)) ? 3
        : 0;
      if (rank && (!best || rank < best.rank || (rank === best.rank && far < best.far))) best = { rank, far, row };
    }
    if (!best) continue;
    if (best.row.score) scores[item.contentid] = best.row.score;
    if (closedMark.test(best.row.name)) closed.push(item.contentid);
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
