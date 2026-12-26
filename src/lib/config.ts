import { existsSync } from "node:fs";
import path from "node:path";

/** pnpm places:update가 만드는 실제 장소 자료 */
export const tourPlacesFile = path.join(
  process.cwd(),
  "src",
  "data",
  "tour-places.json",
);
/**
 * 서버가 시작할 때 자료가 있었는지. 장소는 시작할 때 한 번만 읽으므로,
 * 실행 중에 파일이 생겨도 다시 시작하기 전에는 없는 것으로 본다.
 */
export const hasTourPlaces = existsSync(tourPlacesFile);
export type PlaceData = "sample" | "tour" | "unknown";
/** 장소 자료의 출처. 틀린 값이나 없는 자료를 예시 자료로 바꾸지 않는다. */
export function placeData(): PlaceData {
  const value = setting("PLACE_DATA", "sample");
  return value === "sample" || value === "tour" ? value : "unknown";
}
/** unknown: LLM_PROVIDER 값이 틀려 어느 LLM도 호출하지 않는 상태 */
export type Provider = "mock" | "anthropic" | "openai" | "unknown";
/** 검색 임베딩을 만드는 곳. local은 서버 PC에서 모델을 실행하므로 키가 필요 없다. */
export type EmbeddingProvider = "mock" | "local" | "openai" | "unknown";
/** 앞뒤 공백과 대소문자를 무시한 설정값. 비어 있으면 기본값을 쓴다. */
function setting(name: string, fallback: string) {
  return process.env[name]?.trim().toLowerCase() || fallback;
}
/**
 * 환경 변수를 화면과 서버가 함께 쓰는 설정으로 바꾼다. 키 값 자체는 담지 않는다.
 * Mock은 명시적으로 켠 경우에만 쓰며, 키가 없으면 configured가 false가 될 뿐 자동 전환하지 않는다.
 * 틀린 설정값은 추측하지 않고 configured를 false로 만들며, 값이 아닌 변수 이름만 알린다.
 */
export function config() {
  const llm = setting("LLM_PROVIDER", "openai");
  const mockMode = setting("ENABLE_MOCK_MODE", "false");
  const searchMode = setting("ENABLE_MOCK_SEARCH", "false");
  const vectors = setting("EMBEDDING_PROVIDER", "openai");
  const real = llm === "anthropic" || llm === "openai" ? llm : "unknown";
  const realEmbedding =
    vectors === "local" || vectors === "openai" ? vectors : "unknown";
  const isFlag = (value: string) => value === "true" || value === "false";
  const invalidSettings = [
    ...(real === "unknown" ? ["LLM_PROVIDER"] : []),
    ...(realEmbedding === "unknown" ? ["EMBEDDING_PROVIDER"] : []),
    ...(isFlag(mockMode) ? [] : ["ENABLE_MOCK_MODE"]),
    ...(isFlag(searchMode) ? [] : ["ENABLE_MOCK_SEARCH"]),
    ...(placeData() === "unknown" ? ["PLACE_DATA"] : []),
  ];
  const placeDataError =
    placeData() === "tour" && !hasTourPlaces
      ? "실제 장소 자료가 없습니다. TOUR_API_KEY를 설정하고 pnpm places:update를 실행한 뒤 서버를 다시 시작하세요. 예시 자료를 쓰려면 PLACE_DATA=sample로 바꾸세요."
      : null;
  const mock = mockMode === "true";
  const mockSearch = mock || searchMode === "true";
  const provider: Provider = mock ? "mock" : real;
  const embeddingProvider: EmbeddingProvider = mockSearch
    ? "mock"
    : realEmbedding;
  const openaiKey = !!process.env.OPENAI_API_KEY?.trim();
  const llmKey =
    real === "anthropic" ? !!process.env.ANTHROPIC_API_KEY?.trim() : openaiKey;
  const models = {
    mock: "Mock",
    anthropic: process.env.ANTHROPIC_MODEL?.trim() || "claude-opus-5-6",
    openai: process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini",
    unknown: "",
  };
  const embeddingModels = {
    mock: "Mock",
    local:
      process.env.LOCAL_EMBEDDING_MODEL?.trim() ||
      "Xenova/multilingual-e5-small",
    openai:
      process.env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small",
    unknown: "",
  };
  return {
    mock,
    mockSearch,
    provider,
    debug: process.env.ENABLE_DEBUG_MODE === "true",
    configured:
      !invalidSettings.length &&
      !placeDataError &&
      (mock || (llmKey && (embeddingProvider !== "openai" || openaiKey))),
    invalidSettings,
    placeData: placeData(),
    /** PLACE_DATA=tour인데 자료가 없을 때 할 일을 알리는 문장 */
    placeDataError,
    model: models[provider],
    embeddingProvider,
    embedding: embeddingModels[embeddingProvider],
  };
}
