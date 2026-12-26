// 선택 실행 E2E. 먼저 ENABLE_MOCK_MODE=true 로 서버를 띄운 뒤 실행한다.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results",
  use: { baseURL: process.env.E2E_BASE_URL || "http://localhost:3000" },
});
