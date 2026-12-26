// PLACE_DATA 설정. 자료 파일은 시작할 때 한 번 확인하므로 빈 폴더에서 모듈을 읽는다.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

test("tour인데 자료가 없으면 예시로 바꾸지 않고 명령을 안내한다", async () => {
  const home = process.cwd();
  const dir = mkdtempSync(path.join(os.tmpdir(), "tour-none-"));
  process.chdir(dir);
  process.env.ENABLE_MOCK_MODE = "true";
  process.env.PLACE_DATA = " Tour ";
  const { config } = await import("@/lib/config");
  const { places } = await import("@/lib/rag/places");
  process.chdir(home);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  assert.equal(places.length, 0);
  assert.equal(config().configured, false);
  assert.deepEqual(config().invalidSettings, []);
  assert.match(config().placeDataError!, /pnpm places:update/);
  process.env.PLACE_DATA = "real";
  assert.deepEqual(config().invalidSettings, ["PLACE_DATA"]);
  assert.equal(config().configured, false);
  process.env.PLACE_DATA = "";
  assert.equal(config().placeData, "sample");
  assert.equal(config().configured, true);
});
