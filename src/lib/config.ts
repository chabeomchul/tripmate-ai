export function config() {
  const mock = process.env.ENABLE_MOCK_MODE === "true";
  return {
    mock,
    debug: process.env.ENABLE_DEBUG_MODE === "true",
    configured: mock || !!process.env.OPENAI_API_KEY?.trim(),
    model: mock ? "Mock" : process.env.OPENAI_MODEL || "gpt-4.1-mini",
    embedding: mock
      ? "Mock"
      : process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small",
  };
}
