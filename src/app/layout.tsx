import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/noto-sans-kr";
import "./globals.css";
import { LoginGate } from "@/components/login-gate";
import { SiteHeader } from "@/components/site-header";
import { StatusNotice } from "@/components/status-notice";

export const metadata: Metadata = {
  title: "TripMate AI, 제주 여행 일정",
  description:
    "날짜와 예산, 취향에 맞춰 이동 시간과 비용까지 계산한 제주 여행 일정을 만듭니다.",
};
export const viewport: Viewport = { themeColor: "#ffffff" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko" data-scroll-behavior="smooth">
      <body>
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-white px-4 py-2 focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          본문으로 건너뛰기
        </a>
        <SiteHeader />
        <StatusNotice />
        <LoginGate />
        <main id="main">{children}</main>
        <footer className="mt-20 border-t bg-foam">
          <p className="mx-auto max-w-6xl px-4 py-8 text-sm text-basalt sm:px-6">
            TripMate AI는 교육용 프로젝트입니다. 이동 시간은 추정치이고 장소의
            가격과 영업시간은 실제와 다를 수 있으니 방문 전에 확인하세요.
            항공권은 비용과 추천에 포함하지 않습니다.
          </p>
        </footer>
      </body>
    </html>
  );
}
