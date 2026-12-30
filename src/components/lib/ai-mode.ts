import type { HistoryItem } from "./history";

export type AppConfig = {
  mock: boolean;
  mockSearch: boolean;
  provider: string;
  debug: boolean;
  configured: boolean;
  /** 값이 틀린 환경 변수의 이름. 이전 서버 응답에는 없다. */
  invalidSettings?: string[];
  /** 실제 장소 자료를 쓰도록 설정했지만 자료가 없을 때 할 일 */
  placeDataError?: string | null;
  model: string;
  /** 검색 임베딩을 만드는 곳(mock, local, openai, unknown). 이전 응답은 normalizeConfig가 채운다. */
  embeddingProvider?: string;
  /** 검색 임베딩 모델의 이름 */
  embedding: string;
  /** 이 세션에서 실행 중인 요청이 있는지. 이전 서버 응답에는 없다. */
  busy?: boolean;
  /** 읽지 못한 일정 파일과 저장 실패 안내. 이전 서버 응답에는 없다. */
  storageWarnings?: string[];
  /** 일정을 저장하는 곳. missing은 Vercel에 데이터베이스가 연결되지 않은 상태다. */
  storage?: "file" | "redis" | "missing";
  /** 로그인한 ID. 로그인 기능이 꺼져 있으면 null이고, 이전 서버 응답에는 없다. */
  user?: string | null;
  history: HistoryItem[];
};
type NewerField = "mockSearch" | "provider" | "embeddingProvider";
/** 이전 서버 응답에는 나중에 추가된 필드가 없을 수 있다. */
export type ConfigResponse = Omit<AppConfig, NewerField> &
  Partial<Pick<AppConfig, NewerField>>;

/** 필드가 없던 서버는 검색도 mock을 따르고 실제 LLM과 임베딩은 OpenAI만 썼으므로 그 동작으로 채운다. */
export function normalizeConfig(raw: ConfigResponse): AppConfig {
  const mockSearch = raw.mock || (raw.mockSearch ?? false);
  return {
    ...raw,
    mockSearch,
    provider: raw.mock ? "mock" : (raw.provider ?? "openai"),
    embeddingProvider: mockSearch
      ? "mock"
      : (raw.embeddingProvider ?? "openai"),
  };
}

/** 로컬 모델은 처음 쓸 때 내려받으므로 기다리는 화면에서 이 사실을 알린다. */
export const localWaitHint =
  "로컬 임베딩을 처음 쓰면 모델을 내려받느라 오래 걸릴 수 있습니다. 한 번 받은 뒤에는 더 빨라집니다.";

const providerNames: Record<string, string> = {
  anthropic: "Claude",
  openai: "OpenAI",
  mock: "Mock",
  unknown: "설정 오류",
};
export const providerName = (provider: string) =>
  providerNames[provider] ?? provider;

type Mode = Pick<
  AppConfig,
  | "mock"
  | "mockSearch"
  | "provider"
  | "model"
  | "embeddingProvider"
  | "embedding"
>;
/** 전체 Mock, 실제 LLM + Mock 검색, 실제 LLM + 로컬 검색, 전체 실제를 구분해 설명한다. */
export function describeMode(c: Mode) {
  if (c.mock)
    return {
      kind: "mock" as const,
      title: "Mock 모드",
      detail: "실제 AI를 사용하지 않고 정해진 규칙으로 만든 결과입니다.",
    };
  const title = `${providerName(c.provider)}로 일정 생성`;
  if (c.embeddingProvider === "local")
    return {
      kind: "real" as const,
      title: `${title} · 검색은 로컬 임베딩`,
      detail: `생성 모델 ${c.model}. 검색 임베딩은 서버의 모델(${c.embedding})이 계산해 외부로 보내지 않고 키도 필요 없습니다.`,
    };
  return c.mockSearch
    ? {
        kind: "mixed" as const,
        title: `${title} · 검색은 Mock`,
        detail: `생성 모델 ${c.model}. 장소 검색에는 실제 임베딩을 쓰지 않습니다.`,
      }
    : {
        kind: "real" as const,
        title,
        detail: `생성 모델 ${c.model}, 검색 임베딩 ${c.embedding}.`,
      };
}

// 여기에 없는 변수는 모두 켜고 끄는 값이다.
const allowedValues: Record<string, string> = {
  LLM_PROVIDER: "anthropic 또는 openai",
  EMBEDDING_PROVIDER: "local 또는 openai",
  PLACE_DATA: "sample 또는 tour",
};

/** Vercel은 함수가 끝나면 파일이 사라져 데이터베이스 없이는 일정을 저장할 수 없다. */
export const storageGuide = {
  title: "일정을 저장할 데이터베이스가 연결되지 않았습니다",
  detail:
    "연결하기 전에는 일정을 만들 수 없습니다. Vercel 프로젝트에 Upstash Redis를 연결한 뒤 다시 배포하세요.",
};

/** 환경 변수를 고치는 곳은 서버가 실행되는 곳에 따라 다르다. */
const applySettings = {
  file: "서버의 .env.local을 고친 뒤 서버를 다시 시작하세요.",
  redis:
    "서버의 환경 변수를 고친 뒤 다시 배포하세요. 내 PC라면 .env.local을 고치고 서버를 다시 시작하세요.",
  missing: "Vercel 프로젝트의 환경 변수를 고친 뒤 다시 배포하세요.",
};

/**
 * 틀린 설정값이 있으면 그 변수를, 아니면 이 설정에 필요한 키를 모두 안내한다.
 * 서버는 어떤 키가 빠졌는지 알려 주지 않는다. Mock처럼 AI 설정에 할 일이 없으면 null이다.
 */
export function setupGuide(
  c: Pick<
    AppConfig,
    | "provider"
    | "embeddingProvider"
    | "invalidSettings"
    | "placeDataError"
    | "storage"
  >,
): string | null {
  const restart = applySettings[c.storage ?? "file"];
  if (c.invalidSettings?.length) {
    const allowed = c.invalidSettings.map(
      (name) => `${name}(${allowedValues[name] ?? "true 또는 false"})`,
    );
    return `환경 변수 값이 올바르지 않습니다: ${allowed.join(", ")}. ${restart}`;
  }
  if (c.placeDataError) return c.placeDataError;
  if (c.provider === "mock") return null;
  const searchNeedsKey = c.embeddingProvider === "openai";
  if (c.provider === "anthropic")
    return searchNeedsKey
      ? `일정 생성에는 ANTHROPIC_API_KEY, 장소 검색에는 OPENAI_API_KEY가 필요합니다. OpenAI 키 없이 검색하려면 EMBEDDING_PROVIDER=local(서버에서 실행) 또는 ENABLE_MOCK_SEARCH=true(Mock 검색)로 설정하세요. ${restart}`
      : `Claude로 일정을 만들려면 ANTHROPIC_API_KEY가 필요합니다. ${restart}`;
  if (c.provider === "openai")
    return searchNeedsKey
      ? `일정 생성과 장소 검색에 OPENAI_API_KEY가 필요합니다. 장소 검색만은 EMBEDDING_PROVIDER=local로 바꾸면 키 없이 서버에서 실행할 수 있습니다. ${restart}`
      : `일정 생성에 OPENAI_API_KEY가 필요합니다. ${restart}`;
  return `LLM_PROVIDER 값(${c.provider})과 API 키를 확인하세요. ${restart}`;
}
