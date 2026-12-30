import { NextResponse, type NextRequest } from "next/server";
import {
  brokenMessage,
  loginSettings,
  loginUser,
  requiredMessage,
} from "@/lib/login";

/**
 * 로그인하지 않은 요청을 화면과 API에 닿기 전에 막는다.
 * 여기를 지나도 안전하다고 보지 않고, API 라우트가 로그인을 다시 확인한다.
 */
export function proxy(req: NextRequest) {
  const settings = loginSettings();
  if (settings.state === "off") return NextResponse.next();
  const { pathname, searchParams } = req.nextUrl;
  const api = pathname === "/api" || pathname.startsWith("/api/");
  if (settings.state === "broken")
    return api
      ? NextResponse.json({ error: brokenMessage }, { status: 503 })
      : new NextResponse(
          `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>설정 오류</title><p>${brokenMessage}</p></html>`,
          {
            status: 503,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            },
          },
        );
  if (
    pathname === "/login" ||
    (pathname === "/api/login" && req.method === "POST") ||
    loginUser(settings, req)
  )
    return NextResponse.next();
  if (api)
    return NextResponse.json(
      { error: requiredMessage, loginRequired: true },
      { status: 401 },
    );
  // 화면 이동 때 Next가 붙이는 내부 값은 돌아갈 주소에 남기지 않는다.
  const query = new URLSearchParams(searchParams);
  query.delete("_rsc");
  // "//다른사이트"처럼 다른 사이트로 읽히는 경로가 되지 않게 앞의 /와 \를 하나로 줄인다.
  const next =
    pathname.replace(/^[/\\]+/, "/") + (query.size ? `?${query}` : "");
  const login = new URL("/login", req.nextUrl);
  login.searchParams.set("next", next);
  return NextResponse.redirect(login);
}

/** 빌드 결과물과 public·app의 그림 파일만 확인 없이 내보낸다. */
export const config = {
  matcher: ["/((?!_next/|icon\\.svg$|jeju-sea\\.svg$|favicon\\.ico$).*)"],
};
