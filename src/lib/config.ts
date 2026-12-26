export type Provider = "mock" | "anthropic" | "openai";
/**
 * 환경 변수를 화면과 서버가 함께 쓰는 설정으로 바꾼다. 키 값 자체는 담지 않는다.
 * Mock은 명시적으로 켠 경우에만 쓰며, 키가 없으면 configured가 false가 될 뿐 자동 전환하지 않는다.
 */
export function config() {
  const mock = process.env.ENABLE_MOCK_MODE === "true";
  const mockSearch = mock || process.env.ENABLE_MOCK_SEARCH === "true";
  const real =
    process.env.LLM_PROVIDER?.trim() === "anthropic" ? "anthropic" : "openai";
  const provider: Provider = mock ? "mock" : real;
  const openaiKey = !!process.env.OPENAI_API_KEY?.trim();
  const llmKey =
    real === "anthropic" ? !!process.env.ANTHROPIC_API_KEY?.trim() : openaiKey;
  const models = {
    mock: "Mock",
    anthropic: process.env.ANTHROPIC_MODEL?.trim() || "claude-opus-5-6",
    openai: process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini",
  };
  return {
    mock,
    mockSearch,
    provider,
    debug: process.env.ENABLE_DEBUG_MODE === "true",
    configured: mock || (llmKey && (mockSearch || openaiKey)),
    model: models[provider],
    embedding: mockSearch
      ? "Mock"
      : process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small",
  };
}
