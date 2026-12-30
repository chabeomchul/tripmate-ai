// 테스트가 실제 .data의 일정을 읽거나 바꾸지 않게 한다. route를 부르는 테스트는 이 파일을 불러온다.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

if (!process.env.TRIP_DATA_DIR) {
  const folder = mkdtempSync(path.join(tmpdir(), "tripmate-test-"));
  process.env.TRIP_DATA_DIR = folder;
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  // 셸에 저장소 변수가 있어도 테스트는 실제 저장소에 연결하지 않는다.
  // 테스트가 띄운 자식 프로세스는 폴더와 함께 가짜 저장소 설정도 물려받는다.
  for (const name of Object.keys(process.env))
    if (/^(KV_|UPSTASH_|LOGIN_)|^VERCEL$/.test(name)) delete process.env[name];
}
