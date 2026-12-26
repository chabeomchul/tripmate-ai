// 실제 LLM 호출 테스트: 과금이 발생하므로 명시적으로 opt-in 할 때만 실행한다.
// 선택한 LLM_PROVIDER와 ENABLE_MOCK_SEARCH에 필요한 키만 요구한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/lib/config";
import { family } from "./helpers";
import { generate, merged, session } from "./api";

function skipReason(): string | false {
  if (process.env.RUN_LIVE_API_TESTS !== "true")
    return "RUN_LIVE_API_TESTS=true 일 때만 실행";
  const { mock, mockSearch, provider, configured, invalidSettings } = config();
  if (invalidSettings.length)
    return `설정값이 올바르지 않음: ${invalidSettings.join(", ")}`;
  if (mock) return "실제 LLM 테스트이므로 ENABLE_MOCK_MODE를 꺼야 함";
  if (!configured) {
    const keys = new Set([
      provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY",
      ...(mockSearch ? [] : ["OPENAI_API_KEY"]),
    ]);
    return `${[...keys].join(", ")} 필요 (LLM ${provider}, 검색 ${mockSearch ? "Mock" : "실제"})`;
  }
  return !merged && "graph/rag 미병합";
}

test(
  "실제 API: 일정 1회 생성",
  { skip: skipReason(), timeout: 300000 },
  async () => {
    process.env.ENABLE_DEBUG_MODE = "true";
    const { trip } = await generate(await session(), family());
    assert.equal(trip.itinerary.length, 3);
    // 검색은 설정한 방식(실제 임베딩 또는 Mock)으로, 일정은 실제 LLM으로 만들었는지 확인한다.
    assert.equal(trip.search.model, config().embedding);
    const planned = trip.executionLogs.find(
      (log) => log.nodeName === "generateItinerary",
    );
    assert.ok(planned?.tokenUsage?.output, "LLM 토큰 사용 기록이 없음");
    const known = new Set(trip.context.map((p) => p.id));
    for (const d of trip.itinerary)
      for (const v of d.visits) assert.ok(known.has(v.place.id));
  },
);
