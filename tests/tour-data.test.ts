// 저장소에 있는 실제 장소 자료를 검사한다. 자동 갱신이 부실한 자료를 올리는 것도 막는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { goals } from "../scripts/tour/collect";
import { tourPlacesFile } from "../src/lib/config";
import { parsePlaces } from "../src/lib/rag/places";
import { categories } from "../src/types";

test("실제 장소 자료는 형식이 맞고 분류마다 목표의 80% 이상이다", () => {
  const places = parsePlaces(JSON.parse(readFileSync(tourPlacesFile, "utf8")));
  for (const category of categories) {
    const count = places.filter((p) => p.category === category).length;
    assert.ok(count >= goals[category] * 0.8, `${category} ${count}/${goals[category]}`);
  }
});
