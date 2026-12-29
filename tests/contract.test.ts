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
  delete process.env.LLM_PROVIDER;
  delete process.env.ENABLE_MOCK_SEARCH;
  for (const value of [undefined, "", "1", "false"]) {
    if (value === undefined) delete process.env.ENABLE_MOCK_MODE;
    else process.env.ENABLE_MOCK_MODE = value;
    assert.equal(config().mock, false, String(value));
    assert.equal(config().configured, false, String(value));
  }
  process.env.ENABLE_MOCK_MODE = "true";
  assert.equal(config().configured, true);
  assert.equal(config().model, "Mock");
});

test("LLM_PROVIDER와 Mock 검색 조합별 설정", (t) => {
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  for (const name of Object.keys(process.env))
    if (
      /^(OPENAI|ANTHROPIC)_|^(LLM|EMBEDDING)_PROVIDER$|^LOCAL_EMBEDDING_|^ENABLE_/.test(
        name,
      )
    )
      delete process.env[name];
  assert.equal(config().provider, "openai");
  process.env.LLM_PROVIDER = "anthropic";
  process.env.ENABLE_MOCK_SEARCH = "true";
  assert.equal(config().configured, false, "Anthropic 키 없음");
  assert.equal(config().mock, false);
  process.env.ANTHROPIC_API_KEY = "test-only-not-a-real-key";
  assert.deepEqual(config(), {
    mock: false,
    mockSearch: true,
    provider: "anthropic",
    debug: false,
    configured: true,
    invalidSettings: [],
    placeData: "sample",
    placeDataError: null,
    storage: "file",
    model: "claude-opus-5-6",
    embeddingProvider: "mock",
    embedding: "Mock",
  });
  process.env.ENABLE_MOCK_SEARCH = "false";
  assert.equal(config().configured, false, "실제 검색에는 OpenAI 키 필요");
  process.env.OPENAI_API_KEY = "test-only-not-a-real-key";
  assert.equal(config().configured, true);
  assert.equal(config().embedding, "text-embedding-3-small");
  process.env.ENABLE_MOCK_MODE = "true";
  assert.equal(config().provider, "mock");
  assert.equal(config().mockSearch, true);
});

test("로컬 임베딩은 OpenAI 키 없이 실제 검색을 켠다", (t) => {
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  for (const name of Object.keys(process.env))
    if (
      /^(OPENAI|ANTHROPIC)_|^(LLM|EMBEDDING)_PROVIDER$|^LOCAL_EMBEDDING_|^ENABLE_/.test(
        name,
      )
    )
      delete process.env[name];
  process.env.LLM_PROVIDER = "anthropic";
  process.env.ANTHROPIC_API_KEY = "test-only-not-a-real-key";
  assert.equal(config().embeddingProvider, "openai", "비우면 openai");
  assert.equal(config().configured, false);
  process.env.EMBEDDING_PROVIDER = " Local ";
  assert.equal(config().embeddingProvider, "local");
  assert.equal(config().mockSearch, false);
  assert.equal(config().configured, true);
  process.env.LOCAL_EMBEDDING_MODEL = "team/model";
  assert.equal(config().embedding, "team/model");
  process.env.ENABLE_MOCK_SEARCH = "true";
  assert.equal(config().embeddingProvider, "mock", "명시한 Mock이 우선");
  process.env.ENABLE_MOCK_SEARCH = "false";
  process.env.EMBEDDING_PROVIDER = "claude";
  assert.equal(config().configured, false);
  assert.deepEqual(config().invalidSettings, ["EMBEDDING_PROVIDER"]);
});

test("LLM_PROVIDER와 Mock 설정은 공백과 대소문자를 무시하고 틀린 값은 거부한다", (t) => {
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  for (const name of Object.keys(process.env))
    if (
      /^(OPENAI|ANTHROPIC)_|^(LLM|EMBEDDING)_PROVIDER$|^LOCAL_EMBEDDING_|^ENABLE_/.test(
        name,
      )
    )
      delete process.env[name];
  process.env.OPENAI_API_KEY = "test-only-not-a-real-key";
  process.env.ANTHROPIC_API_KEY = "test-only-not-a-real-key";
  for (const [value, provider] of [
    [" Anthropic ", "anthropic"],
    ["OPENAI", "openai"],
    ["  ", "openai"],
  ]) {
    process.env.LLM_PROVIDER = value;
    assert.equal(config().provider, provider);
    assert.equal(config().configured, true);
  }
  process.env.ENABLE_MOCK_SEARCH = " True ";
  assert.equal(config().mockSearch, true);
  process.env.ENABLE_MOCK_MODE = "TRUE";
  assert.equal(config().mock, true);
  process.env.ENABLE_MOCK_MODE = " False ";
  assert.equal(config().mock, false);
  assert.equal(config().configured, true);

  process.env.LLM_PROVIDER = "claude";
  process.env.ENABLE_MOCK_SEARCH = "yes";
  assert.equal(config().configured, false);
  assert.equal(config().provider, "unknown");
  assert.deepEqual(config().invalidSettings, [
    "LLM_PROVIDER",
    "ENABLE_MOCK_SEARCH",
  ]);
  assert.ok(!/claude|yes/.test(JSON.stringify(config())));
});

test("config는 API 키를 노출하지 않는다", (t) => {
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  process.env.OPENAI_API_KEY = "test-only-not-a-real-key";
  process.env.ANTHROPIC_API_KEY = "test-only-not-a-real-key";
  assert.ok(!JSON.stringify(config()).includes("test-only-not-a-real-key"));
});
