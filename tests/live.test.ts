// 실제 OpenAI 호출 테스트: 과금이 발생하므로 명시적으로 opt-in 할 때만 실행한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { family } from "./helpers";
import { generate, merged, session } from "./api";

const skip =
  process.env.RUN_LIVE_API_TESTS !== "true"
    ? "RUN_LIVE_API_TESTS=true 일 때만 실행"
    : !process.env.OPENAI_API_KEY || process.env.ENABLE_MOCK_MODE === "true"
      ? "OPENAI_API_KEY 필요, Mock 모드는 꺼야 함"
      : !merged && "graph/rag 미병합";

test("실제 API: 일정 1회 생성", { skip, timeout: 300000 }, async () => {
  process.env.ENABLE_DEBUG_MODE = "true";
  const { trip } = await generate(await session(), family());
  assert.equal(trip.itinerary.length, 3);
  assert.notEqual(trip.search.model, "Mock");
  const known = new Set(trip.context.map((p) => p.id));
  for (const d of trip.itinerary)
    for (const v of d.visits) assert.ok(known.has(v.place.id));
});
