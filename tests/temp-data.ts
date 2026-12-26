// 테스트가 실제 .data의 일정을 읽거나 바꾸지 않게 한다. route를 부르는 테스트는 이 파일을 불러온다.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

if (!process.env.TRIP_DATA_DIR) {
  const folder = mkdtempSync(path.join(tmpdir(), "tripmate-test-"));
  process.env.TRIP_DATA_DIR = folder;
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
}
