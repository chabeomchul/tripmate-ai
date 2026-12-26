export type AppConfig = {
  mock: boolean;
  mockSearch: boolean;
  provider: string;
  debug: boolean;
  configured: boolean;
  /** 값이 틀린 환경 변수의 이름. 이전 서버 응답에는 없다. */
  invalidSettings?: string[];
  model: string;
  embedding: string;
  /** 이 세션에서 실행 중인 요청이 있는지. 이전 서버 응답에는 없다. */
  busy?: boolean;
  history: { runId: string; threadId: string; title: string }[];
};
/** 이전 서버 응답에는 mockSearch와 provider가 없을 수 있다. */
export type ConfigResponse = Omit<AppConfig, "mockSearch" | "provider"> &
  Partial<Pick<AppConfig, "mockSearch" | "provider">>;

/** 필드가 없던 서버는 검색도 mock을 따르고 LLM은 OpenAI만 썼으므로 그 동작으로 채운다. */
export const normalizeConfig = (raw: ConfigResponse): AppConfig => ({
  ...raw,
  mockSearch: raw.mock || (raw.mockSearch ?? false),
  provider: raw.mock ? "mock" : (raw.provider ?? "openai"),
});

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
  "mock" | "mockSearch" | "provider" | "model" | "embedding"
>;
/** 전체 Mock, 실제 LLM + Mock 검색, 전체 실제를 구분해 설명한다. */
export function describeMode(c: Mode) {
  if (c.mock)
    return {
      kind: "mock" as const,
      title: "Mock 모드",
      detail: "실제 AI를 사용하지 않고 정해진 규칙으로 만든 결과입니다.",
    };
  const title = `${providerName(c.provider)}로 일정 생성`;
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

/**
 * 틀린 설정값이 있으면 그 변수를, 아니면 이 설정에 필요한 키를 모두 안내한다.
 * 서버는 어떤 키가 빠졌는지 알려 주지 않는다.
 */
export function setupGuide(
  c: Pick<AppConfig, "provider" | "mockSearch" | "invalidSettings">,
) {
  const restart = "서버의 .env.local을 고친 뒤 서버를 다시 시작하세요.";
  if (c.invalidSettings?.length) {
    const allowed = c.invalidSettings.map((name) =>
      name === "LLM_PROVIDER"
        ? `${name}(anthropic 또는 openai)`
        : `${name}(true 또는 false)`,
    );
    return `환경 변수 값이 올바르지 않습니다: ${allowed.join(", ")}. ${restart}`;
  }
  if (c.provider === "anthropic")
    return c.mockSearch
      ? `Claude로 일정을 만들려면 ANTHROPIC_API_KEY가 필요합니다. ${restart}`
      : `일정 생성에는 ANTHROPIC_API_KEY, 장소 검색에는 OPENAI_API_KEY가 필요합니다. 검색만 Mock으로 쓰려면 ENABLE_MOCK_SEARCH=true로 설정하세요. ${restart}`;
  if (c.provider === "openai")
    return `${c.mockSearch ? "일정 생성" : "일정 생성과 장소 검색"}에 OPENAI_API_KEY가 필요합니다. ${restart}`;
  return `LLM_PROVIDER 값(${c.provider})과 API 키를 확인하세요. ${restart}`;
}
