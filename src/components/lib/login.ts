import { ApiError, errorMessage } from "@/hooks/api";

export const loginPath = "/login";

/**
 * 로그인한 뒤 돌아갈 곳. 주소창으로 들어온 값이므로 같은 사이트의 화면 경로만 받는다.
 * "/.//evil.com"처럼 풀고 나면 다른 사이트가 되는 값도 첫 화면으로 바꾼다.
 */
export function safeNext(next: string | null) {
  const base = "http://same.site";
  if (!next?.startsWith("/") || !URL.canParse(next, base)) return "/";
  const { origin, pathname, search, hash } = new URL(next, base);
  const screen = !/^\/(\/|(login|api)(\/|$))/.test(pathname);
  return origin === base && screen ? pathname + search + hash : "/";
}

export const loginUrl = (next: string) =>
  next === "/" ? loginPath : `${loginPath}?next=${encodeURIComponent(next)}`;

/** 로그인하지 못한 이유와 할 일. ID와 비밀번호 중 무엇이 틀렸는지는 알 수 없다. */
export function loginFailure(e: unknown) {
  const detail = errorMessage(e);
  switch (e instanceof ApiError ? e.status : undefined) {
    case 401:
      return {
        title: "ID 또는 비밀번호가 맞지 않습니다",
        detail: "대소문자를 확인하고 다시 입력하세요.",
      };
    case 429:
      return { title: "로그인 시도가 너무 많습니다", detail };
    case 503:
      return { title: "서버의 로그인 설정에 문제가 있습니다", detail };
    default:
      return { title: "로그인하지 못했습니다", detail };
  }
}
