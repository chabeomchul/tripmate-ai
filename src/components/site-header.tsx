"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FlaskConical } from "lucide-react";
import { cn } from "@/components/lib/cn";
import { loginPath } from "@/components/lib/login";
import { useAppConfig } from "@/hooks/use-app-config";
import { TripHistory } from "./trip-history";
import { UserMenu } from "./user-menu";

export function SiteHeader() {
  const { config } = useAppConfig();
  const path = usePathname();
  const nav = (href: string) =>
    cn(
      "inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2.5 text-[15px] font-semibold text-basalt hover:bg-foam hover:text-ink sm:px-3",
      path === href && "text-sea",
    );
  return (
    <header className="sticky top-0 z-40 border-b bg-white">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-1 px-4 sm:px-6">
        <Link
          href="/"
          // 로그인하기 전에 미리 받으면 /login으로 돌아오는 응답이 저장된다.
          prefetch={path === loginPath ? false : undefined}
          className="mr-auto flex items-center gap-2.5 rounded-md"
        >
          <Logo />
          <span className="text-lg font-extrabold tracking-tight">
            TripMate<span className="max-sm:sr-only"> AI</span>
          </span>
        </Link>
        {path !== loginPath && (
          <nav aria-label="주 메뉴" className="flex items-center">
            <Link href="/" className={cn(nav("/"), "max-sm:hidden")}>
              일정 만들기
            </Link>
            <TripHistory />
            {config?.debug && (
              <Link href="/developer" className={nav("/developer")}>
                <FlaskConical className="size-4" aria-hidden />
                개발자 모드
              </Link>
            )}
            <UserMenu />
          </nav>
        )}
      </div>
    </header>
  );
}

function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
      <path
        d="M16 1.5 28.6 8.75v14.5L16 30.5 3.4 23.25V8.75Z"
        className="fill-sea"
      />
      <path d="M5 19c4-9 8-10 11-10s7 1 11 10Z" className="fill-shallow" />
      <path
        d="M4 20c4-2 8 2 12 0s8-2 12 0v3L16 30 4 23Z"
        className="fill-lagoon"
      />
    </svg>
  );
}
