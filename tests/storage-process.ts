// 저장 테스트가 새 프로세스로 띄우는 스크립트. 서버 재시작처럼 모든 모듈과 메모리를 새로 시작한다.
import { readFileSync } from "node:fs";
import { get, session, trip } from "./api";

type Step = { path: string; body?: Record<string, unknown> };
const { cookie: given, steps } = JSON.parse(readFileSync(0, "utf8")) as {
  cookie?: string;
  steps: Step[];
};
async function run() {
  const cookie = given ?? (await session());
  const results: unknown[] = [];
  for (const { path, body } of steps)
    results.push(
      body
        ? (await trip(path, body, cookie)).trip
        : await (await get(path, cookie)).json(),
    );
  process.stdout.write(JSON.stringify({ cookie, results }));
}
void run();
