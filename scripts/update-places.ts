// 한국관광공사 TourAPI에서 제주 장소를 받아 앱이 읽는 파일로 저장한다. 사용법은 README의 "장소 자료"에 있다.
import path from "node:path";
import { categories, type Place } from "@/types";
import { tourPlacesFile } from "@/lib/config";
import { parsePlaces } from "@/lib/rag/places";
import { createClient, decodeKey, operations, redact, TourError } from "./tour/client";
import { changes, collect, goals, openUsage, readJson, writeJson } from "./tour/collect";

/** 개발계정 한도는 기능별 하루 1,000건이다. 다른 곳에서 쓴 호출을 감안해 조금 남긴다. */
const dailyLimit = 950;
/** 이보다 적게 모이면 기존 자료를 덮어쓰지 않는다. */
const minimum = 400;

async function main() {
  const key = decodeKey(process.env.TOUR_API_KEY);
  if (!key) {
    console.error("TOUR_API_KEY가 없습니다. 공공데이터포털에서 받은 인증키를 .env.local이나 환경 변수에 넣고 다시 실행하세요.");
    return 1;
  }
  const print = (line: string) => console.log(redact(line, key));
  const cache = path.join(process.cwd(), ".cache", "tour");
  const usage = await openUsage(cache, dailyLimit);
  // 아직 유효한 기존 장소를 먼저 남긴다. 파일이 없으면 처음처럼 모두 새로 고른다.
  const saved = await readJson<Place[]>(tourPlacesFile);
  const previous = Array.isArray(saved) ? saved : [];
  const showCalls = () =>
    print("오늘 호출: " + operations.map((op) => `${op} ${usage.calls()[op] ?? 0}`).join(", "));
  try {
    const { places, drops, failures, kept } = await collect(
      createClient({ key, spend: usage.spend }), cache, print, undefined, previous,
    );
    const count = (values: string[]) =>
      [...new Set(values)].map((v) => `${v} ${values.filter((x) => x === v).length}`).join(", ");
    print(`\n고른 장소 ${places.length}곳`);
    print("종류: " + categories.map((c) => `${c} ${places.filter((p) => p.category === c).length}/${goals[c]}`).join(", "));
    print("지역: " + count(places.map((p) => p.region)));
    print("추정한 값: " + count(places.flatMap((p) => p.estimated ?? [])));
    print("제외: " + ([...drops].map(([reason, n]) => `${reason} ${n}`).join(", ") || "없음"));
    print(`실패 ${failures.length}건` + failures.slice(0, 20).map((f) => `\n  ${f.op} ${f.id}: ${f.message}`).join(""));
    if (kept.length) print(`상세 정보를 받지 못해 이전 자료를 남긴 ${kept.length}곳: ${kept.join(", ")}`);
    showCalls();
    const empty = categories.filter((c) => !places.some((p) => p.category === c));
    if (places.length < minimum || empty.length) {
      print(`장소가 부족해 저장하지 않았습니다(최소 ${minimum}곳, 모든 종류 필요). 실패한 곳은 다시 실행하면 이어서 받습니다.`);
      return 1;
    }
    const checked = parsePlaces(places);
    await writeJson(tourPlacesFile, checked);
    if (previous.length) {
      const { added, removed } = changes(previous, checked);
      print(`추가 ${added.length}곳: ${added.join(", ") || "없음"}`);
      print(`삭제 ${removed.length}곳: ${removed.join(", ") || "없음"}`);
    }
    print(`저장: ${path.relative(process.cwd(), tourPlacesFile)}\nPLACE_DATA=tour로 바꾸고 서버를 다시 시작하면 이 자료를 씁니다.`);
    if (failures.length) print("실패한 곳은 다시 실행하면 이어서 받습니다.");
    return 0;
  } catch (error) {
    showCalls();
    if (error instanceof TourError) {
      print("중단: " + error.message);
      if (error.kind === "daily") print("받은 자료는 저장해 두었습니다. 한국 시각으로 날짜가 바뀐 뒤 같은 명령을 실행하면 이어서 받습니다.");
      else if (error.kind === "failed") print("받은 자료는 저장해 두었습니다. 잠시 뒤 같은 명령을 실행하면 이어서 받습니다.");
    } else print("중단: " + (error instanceof Error ? error.message : "알 수 없는 오류"));
    print("기존 장소 자료는 바꾸지 않았습니다.");
    return error instanceof TourError && error.kind === "daily" ? 2 : 1;
  }
}
main().then((code) => {
  process.exitCode = code;
});
