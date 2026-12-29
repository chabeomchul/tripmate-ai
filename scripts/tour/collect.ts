import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { distance } from "@/lib/engine";
import { categories, type Category, type Place } from "@/types";
import { TourError, type Client, type Item, type Operation, type Page } from "./client";
import { convert, listProblem, nameOf, regionOf, type Raw } from "./convert";
import { kindOf } from "./kinds";
import { clean } from "./text";

/** 종류별 목표 수. 합계 300곳 */
export const goals: Record<Category, number> = {
  attraction: 75, restaurant: 70, cafe: 45, activity: 35, indoor: 35, hotel: 40,
};
export const contentTypes = ["12", "14", "28", "32", "38", "39"];
/** 상세 정보를 볼 후보는 목표의 몇 배까지 받을지 */
const poolRatio = 2.5;
const rows = 100;
/** 연달아 이만큼 실패하면 서비스 장애로 보고 멈춘다. */
const maxFailuresInRow = 8;

/** 한국 시각의 날짜. 하루 한도와 확인일에 쓴다. */
export const today = (now = new Date()) =>
  new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    // 없거나 중간에 끊긴 파일은 다시 받는다.
    return null;
  }
}
/** 쓰는 도중에 멈춰도 깨진 파일이 남지 않게 옆에 쓴 뒤 바꾼다. */
export async function writeJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file + ".tmp", JSON.stringify(value, null, 1) + "\n");
  await rename(file + ".tmp", file);
}

type Usage = { date: string; calls: Partial<Record<Operation, number>> };
/** 기능별 하루 호출 수를 파일에 남겨, 다시 실행해도 한도를 이어서 센다. */
export async function openUsage(dir: string, limit: number, now = () => new Date()) {
  const file = path.join(dir, "usage.json");
  let usage: Usage = (await readJson<Usage>(file)) ?? { date: today(now()), calls: {} };
  return {
    calls: () => usage.calls,
    async spend(op: Operation) {
      if (usage.date !== today(now())) usage = { date: today(now()), calls: {} };
      const used = usage.calls[op] ?? 0;
      if (used >= limit)
        throw new TourError("daily", `${op}의 오늘 호출 ${used}건으로 정한 한도 ${limit}건에 닿았습니다.`);
      usage.calls[op] = used + 1;
      await writeJson(file, usage);
    },
  };
}

type Candidate = { item: Item; category: Category; region: string };
/** 같은 곳이 여러 번 등록된 경우를 거른다. 이름이 같거나, 한쪽 이름을 포함하면서 100m 안에 있으면 같은 곳이다. */
export function isDuplicate(a: Item, b: Item) {
  const [x, y] = [a, b].map((i) => nameOf(i).toLowerCase().replace(/[\s()[\]·,.-]/g, ""));
  if (x === y) return true;
  if (!x.includes(y) && !y.includes(x)) return false;
  const point = (i: Item) => ({ latitude: Number(i.mapy), longitude: Number(i.mapx) });
  return distance(point(a), point(b)) < 0.1;
}
/**
 * 목록에서 상세 정보를 볼 후보를 고른다. 기존 자료에 있던 곳(previous)은 모두 넣고,
 * 남은 자리는 지역마다 돌아가며 뽑아 한 지역에 몰리지 않게 한다.
 */
export function choosePool(
  items: Item[],
  drops: Map<string, number>,
  ratio = poolRatio,
  previous: ReadonlySet<string> = new Set(),
) {
  const drop = (reason: string) => void drops.set(reason, (drops.get(reason) ?? 0) + 1);
  const seen: Item[] = [];
  const queues = new Map<Category, Map<string, Candidate[]>>();
  const known = (item: Item) => previous.has("tour-" + item.contentid);
  // 같은 곳이 두 번 등록됐으면 기존 것을 남기도록 기존 장소를 먼저 본다.
  // 사진이 등록된 곳은 소개 정보도 충실한 편이라 먼저 본다. 사진 자체는 저장하지 않는다.
  const ordered = [...items].sort(
    (a, b) =>
      Number(known(b)) - Number(known(a)) ||
      Number(!!b.firstimage) - Number(!!a.firstimage) ||
      (b.modifiedtime ?? "").localeCompare(a.modifiedtime ?? "") ||
      a.contentid.localeCompare(b.contentid),
  );
  for (const item of ordered) {
    const problem = listProblem(item);
    if (problem) {
      drop(problem);
      continue;
    }
    if (seen.some((other) => isDuplicate(item, other))) {
      drop("중복");
      continue;
    }
    seen.push(item);
    const category = kindOf(item.lclsSystm3, nameOf(item))!.category;
    const region = regionOf(clean(item.addr1))!;
    const byRegion = queues.get(category) ?? new Map<string, Candidate[]>();
    queues.set(category, byRegion);
    byRegion.set(region, [...(byRegion.get(region) ?? []), { item, category, region }]);
  }
  return categories.flatMap((category) => {
    const regional = [...(queues.get(category)?.values() ?? [])];
    const picked = regional.flat().filter((c) => known(c.item));
    const lists = regional.map((list) => list.filter((c) => !known(c.item)));
    const size = Math.round(goals[category] * ratio);
    for (let turn = 0; picked.length < size && lists.some((l) => l.length > turn); turn++)
      for (const list of lists) if (list[turn] && picked.length < size) picked.push(list[turn]);
    return picked;
  });
}
type Scored = { place: Place; quality: number; code: string };
/**
 * 기존 자료에 있던 곳(previous)을 먼저 고르고, 빈자리는 정보가 충실한 곳부터 채운다.
 * 이미 많이 고른 지역과 세부 분류는 순위를 낮춘다.
 */
export function choosePlaces(scored: Scored[], previous: ReadonlySet<string> = new Set()): Place[] {
  return categories.flatMap((category) => {
    const found = scored.filter((s) => s.place.category === category);
    const picked: Scored[] = [];
    const varied = category !== "restaurant" && category !== "cafe" && category !== "hotel";
    const groups = [true, false].map((old) => found.filter((s) => previous.has(s.place.id) === old));
    for (const left of groups) while (left.length && picked.length < goals[category]) {
      const value = (s: Scored) =>
        s.quality -
        0.25 * picked.filter((p) => p.place.region === s.place.region).length -
        (varied ? 0.15 * picked.filter((p) => p.code === s.code).length : 0);
      const best = left.reduce((a, b) =>
        value(b) > value(a) || (value(b) === value(a) && b.place.id < a.place.id) ? b : a,
      );
      picked.push(...left.splice(left.indexOf(best), 1));
    }
    return picked.map((s) => s.place);
  });
}

type Named = Pick<Place, "id" | "name">;
/** 지난 자료와 비교해 새로 들어오고 빠진 장소의 이름. 이름이 바뀌어도 id가 같으면 같은 곳이다. */
export function changes(before: Named[], after: Named[]) {
  const only = (list: Named[], other: Named[]) => {
    const ids = new Set(other.map((p) => p.id));
    return list.filter((p) => !ids.has(p.id)).map((p) => p.name);
  };
  return { added: only(after, before), removed: only(before, after) };
}

export type Result = {
  places: Place[];
  drops: Map<string, number>;
  failures: { id: string; op: Operation; message: string }[];
  /** 상세 정보를 받지 못해 이전 자료를 그대로 남긴 곳의 이름 */
  kept: string[];
};
/** 이어받기에 필요한 항목만 저장한다. 사진 주소는 등록 여부만 남긴다. */
function slim(item: Item): Item {
  return Object.fromEntries(
    Object.entries(item)
      .filter(([k, v]) => v !== "" && !/^(firstimage2|roomimg.*|cpyrhtDivCd)$/.test(k))
      .map(([k, v]) => [k, k === "firstimage" ? "있음" : v]),
  );
}
export async function collect(
  client: Client,
  dir: string,
  log: (line: string) => void = () => {},
  now = () => new Date(),
  saved: readonly Place[] = [],
): Promise<Result> {
  const previous = new Set(saved.map((p) => p.id));
  const failures: Result["failures"] = [];
  let failedInRow = 0;
  async function call(id: string, op: Operation, params: Record<string, string>) {
    try {
      const page = await client.call(op, params);
      failedInRow = 0;
      return page;
    } catch (error) {
      if (!(error instanceof TourError) || error.kind !== "failed") throw error;
      failures.push({ id, op, message: error.message });
      if (++failedInRow >= maxFailuresInRow)
        throw new TourError("failed", `${maxFailuresInRow}번 연달아 실패해 멈췄습니다. 마지막 오류: ${error.message}`);
      return null;
    }
  }
  async function list(type: string): Promise<Item[]> {
    const file = path.join(dir, `list-${type}.json`);
    const saved = await readJson<{ date: string; items: Item[] }>(file);
    if (saved?.date === today(now())) return saved.items;
    const items: Item[] = [];
    let page: Page | null;
    for (let pageNo = 1; ; pageNo++) {
      page = await call(`목록 ${type}`, "areaBasedList2", {
        contentTypeId: type, lDongRegnCd: "50", arrange: "C",
        numOfRows: String(rows), pageNo: String(pageNo),
      });
      // 일부만 받은 목록으로 고르면 결과가 한쪽으로 치우치므로 여기서 멈춘다.
      if (!page) throw new TourError("failed", `분류 ${type} 목록을 받지 못했습니다.`);
      items.push(...page.items.map(slim));
      if (!page.items.length || items.length >= page.totalCount) break;
    }
    const unique = [...new Map(items.map((i) => [i.contentid, i])).values()];
    await writeJson(file, { date: today(now()), items: unique });
    return unique;
  }
  const raws = new Map<string, Raw>();
  /** 저장된 상세 정보가 없거나 원본이 수정됐을 때만 부른다. */
  async function detail(item: Item, part: "intro" | "info" | "common") {
    const id = item.contentid;
    const file = path.join(dir, "detail", id + ".json");
    let raw = raws.get(id);
    if (!raw) {
      const saved = await readJson<Raw>(file);
      raw = saved?.list?.modifiedtime === item.modifiedtime && saved
        ? { ...saved, list: item }
        : { list: item, checkedAt: today(now()) };
      raws.set(id, raw);
    }
    if (raw[part]) return raw;
    const [op, params] = {
      intro: ["detailIntro2", { contentId: id, contentTypeId: item.contenttypeid }],
      info: ["detailInfo2", { contentId: id, contentTypeId: item.contenttypeid, numOfRows: "50", pageNo: "1" }],
      common: ["detailCommon2", { contentId: id }],
    }[part] as [Operation, Record<string, string>];
    const page = await call(id, op, params);
    if (!page) return null;
    if (part === "info") raw.info = page.items.map(slim);
    else raw[part] = slim(page.items[0] ?? {});
    await writeJson(file, raw);
    return raw;
  }

  const items: Item[] = [];
  for (const type of contentTypes) {
    const found = await list(type);
    log(`분류 ${type}: ${found.length}곳`);
    items.push(...found);
  }
  const drops = new Map<string, number>();
  const pool = choosePool(items, drops, poolRatio, previous);
  log(`상세 정보를 확인할 후보 ${pool.length}곳`);
  const usable = new Map<string, Raw>();
  /** 상세 호출에 실패한 기존 장소의 이전 자료 */
  const stale = new Map<string, Scored>();
  /** 새 장소는 넣지 않는다. 기존 장소는 받은 자료만으로 제외 규칙에 걸리지 않으면 이전 자료를 남긴다. */
  function failed(item: Item) {
    const id = "tour-" + item.contentid;
    usable.delete(id);
    const place = saved.find((p) => p.id === id);
    if (!place) return;
    const result = convert(raws.get(item.contentid)!);
    if ("drop" in result) drops.set(result.drop, (drops.get(result.drop) ?? 0) + 1);
    else stale.set(id, { place, quality: result.quality, code: item.lclsSystm3 });
  }
  for (const [index, { item }] of pool.entries()) {
    if (index && index % 100 === 0) log(`  ${index}/${pool.length}`);
    const raw = await detail(item, "intro");
    // 음식점, 쇼핑, 문화시설의 요금은 반복 정보(detailInfo2)에 없거나 소개 정보에 있다.
    if (!raw || (["12", "28", "32"].includes(item.contenttypeid) && !(await detail(item, "info")))) {
      failed(item);
      continue;
    }
    usable.set("tour-" + item.contentid, raw);
  }
  // 개요는 고른 곳만 받는다. 개요에서 휴업이 드러나 빠지면 다음 후보로 다시 고른다.
  for (;;) {
    const scored: Scored[] = [...stale.values()];
    // 이름이 겹치면 저장할 수 없으므로, 이전 자료로 남긴 곳과 같은 이름의 새 장소는 뺀다.
    const taken = new Set(scored.map((s) => s.place.name));
    const rejected = new Map<string, number>();
    for (const raw of usable.values()) {
      const result = convert(raw);
      if ("drop" in result) rejected.set(result.drop, (rejected.get(result.drop) ?? 0) + 1);
      else if (!taken.has(result.place.name)) scored.push({ ...result, code: raw.list.lclsSystm3 });
    }
    const places = choosePlaces(scored, previous);
    const missing = places.filter((p) => !stale.has(p.id) && !usable.get(p.id)!.common);
    if (!missing.length) {
      for (const [reason, n] of rejected) drops.set(reason, (drops.get(reason) ?? 0) + n);
      const kept = places.filter((p) => stale.has(p.id)).map((p) => p.name);
      return { places, drops, failures, kept };
    }
    log(`개요 ${missing.length}곳 받는 중`);
    for (const { id } of missing) {
      const item = usable.get(id)!.list;
      if (!(await detail(item, "common"))) failed(item);
    }
  }
}
