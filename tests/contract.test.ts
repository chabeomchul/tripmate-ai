// 공통 계약 테스트: 입력 Zod 스키마와 설정 함수. 다른 워커 모듈 없이 실행된다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { change, days, nodes, preferences } from "../src/types";
import { config } from "../src/lib/config";
import { family } from "./helpers";

const ok = (v: unknown) => preferences.safeParse(v).success;
const threadId = "00000000-0000-4000-8000-000000000000";

test("시연 입력은 유효하고 2박3일이다", () => {
  assert.equal(ok(family()), true);
  assert.equal(days(family()), 3);
});

test("TC18 날짜 오류: 역순·8일·형식·존재하지 않는 날짜", () => {
  assert.equal(ok(family({ endDate: "2027-01-14" })), false);
  assert.equal(ok(family({ endDate: "2027-01-22" })), false);
  assert.equal(ok(family({ startDate: "" })), false);
  assert.equal(ok(family({ startDate: "2027-02-30" })), false);
  assert.equal(ok(family({ dayStart: "20:00", dayEnd: "09:00" })), false);
});

test("TC23 Zod 오류: 인원·예산·관심사·목적지", () => {
  assert.equal(ok(family({ adults: 0 })), false);
  assert.equal(ok(family({ budget: 0 })), false);
  assert.equal(ok(family({ budget: 1.5 })), false);
  assert.equal(ok(family({ interests: [] })), false);
  assert.equal(ok({ ...family(), destination: "부산" }), false);
});

test("변경 요청: chat은 메시지, 나머지 동작은 placeId 필수", () => {
  const valid = (v: object) =>
    change.safeParse({ threadId, message: "", ...v }).success;
  assert.equal(valid({ action: "chat" }), false);
  assert.equal(valid({ action: "chat", message: "둘째 날 실내" }), true);
  assert.equal(valid({ action: "lock" }), false);
  assert.equal(valid({ action: "lock", placeId: "a1" }), true);
  assert.equal(valid({ action: "drop", placeId: "a1" }), false);
});

test("그래프 노드 이름 계약", () => {
  assert.equal(new Set(nodes).size, 10);
});

test("TC24 Mock은 명시적으로 켤 때만: 키가 없어도 자동 전환 없음", (t) => {
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  delete process.env.OPENAI_API_KEY;
  for (const value of [undefined, "", "TRUE", "1", "false"]) {
    if (value === undefined) delete process.env.ENABLE_MOCK_MODE;
    else process.env.ENABLE_MOCK_MODE = value;
    assert.equal(config().mock, false, String(value));
    assert.equal(config().configured, false, String(value));
  }
  process.env.ENABLE_MOCK_MODE = "true";
  assert.equal(config().configured, true);
  assert.equal(config().model, "Mock");
});

test("config는 API 키를 노출하지 않는다", (t) => {
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  process.env.OPENAI_API_KEY = "test-only-not-a-real-key";
  assert.ok(!JSON.stringify(config()).includes("test-only-not-a-real-key"));
});
