// 화면 E2E 설정. 기본은 Mock 운영 서버를 직접 띄우고 테스트가 끝나면 내린다.
// 이미 띄운 서버를 쓰려면 E2E_BASE_URL을 지정한다.
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const external = process.env.E2E_BASE_URL;
const baseURL = external || "http://localhost:3100";
// Windows에서는 새로 내려받지 않고 설치된 Edge를 쓴다. E2E_CHANNEL로 바꿀 수 있다.
const channel =
  process.env.E2E_CHANNEL ||
  (process.platform === "win32" ? "msedge" : undefined);

// 실제 .data에 테스트 일정을 남기지 않도록 서버마다 임시 폴더에 저장하고 끝나면 지운다.
const data = path.join(tmpdir(), `tripmate-e2e-${process.pid}`);
if (!external)
  process.on("exit", () => rmSync(data, { recursive: true, force: true }));

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  use: {
    baseURL,
    channel,
    locale: "ko-KR",
    // 날짜 입력 칸의 연-월-일 순서는 브라우저 언어를 따른다.
    launchOptions: { args: ["--lang=ko-KR"] },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    {
      name: "mobile",
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: external
    ? undefined
    : [
        {
          // 개발 서버의 HMR 메시지가 콘솔 검사에 섞이지 않도록 빌드 결과를 실행한다.
          command: "pnpm build && pnpm start -p 3100",
          cwd: "../..",
          url: baseURL,
          timeout: 300_000,
          reuseExistingServer: false,
          env: {
            ENABLE_MOCK_MODE: "true",
            // .env.local이 실제 장소를 써도 시험은 예시 자료로 한다.
            PLACE_DATA: "sample",
            ENABLE_DEBUG_MODE: "true",
            TRIP_DATA_DIR: path.join(data, "debug-on"),
          },
        },
        {
          // 앞 서버의 빌드가 끝난 뒤 시작한다. 개발자 모드를 끈 확인용이다.
          command: "pnpm start -p 3101",
          cwd: "../..",
          url: "http://localhost:3101",
          timeout: 120_000,
          reuseExistingServer: false,
          env: {
            ENABLE_MOCK_MODE: "true",
            // .env.local이 실제 장소를 써도 시험은 예시 자료로 한다.
            PLACE_DATA: "sample",
            ENABLE_DEBUG_MODE: "false",
            TRIP_DATA_DIR: path.join(data, "debug-off"),
          },
        },
      ],
});
