"use client";
import { useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDown, FlaskConical, History } from "lucide-react";
import { cn } from "@/components/lib/cn";
import { useAppConfig } from "@/hooks/use-app-config";
import { useTripStore } from "@/stores/trip-store";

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
        <Link href="/" className="mr-auto flex items-center gap-2.5 rounded-md">
          <Logo />
          <span className="text-lg font-extrabold tracking-tight">
            TripMate<span className="max-sm:sr-only"> AI</span>
          </span>
        </Link>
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
        </nav>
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

function TripHistory() {
  const history = useTripStore((s) => s.config?.history);
  const openThread = useTripStore((s) => s.openThread);
  const busy = useTripStore((s) => s.run.status === "streaming");
  const menu = useRef<HTMLDetailsElement>(null);
  const router = useRouter();
  if (!history?.length) return null;
  // 한 여행을 여러 번 수정하면 실행 기록이 쌓이므로 여행(thread)마다 최신 기록만 보여 준다.
  const threads = history.filter(
    (h, i) => history.findIndex((x) => x.threadId === h.threadId) === i,
  );
  return (
    <details
      ref={menu}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape") menu.current?.removeAttribute("open");
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget))
          e.currentTarget.removeAttribute("open");
      }}
    >
      <summary className="flex min-h-11 list-none items-center gap-1.5 rounded-lg px-2.5 text-[15px] font-semibold text-basalt hover:bg-foam hover:text-ink sm:px-3 [&::-webkit-details-marker]:hidden">
        <History className="size-4" aria-hidden />
        <span className="max-sm:sr-only">지난 일정</span>
        <ChevronDown className="size-4 max-sm:hidden" aria-hidden />
      </summary>
      <ul className="absolute right-0 mt-1 max-h-80 w-72 overflow-y-auto rounded-xl border bg-white p-1.5 shadow-panel max-sm:fixed max-sm:inset-x-4 max-sm:top-17 max-sm:w-auto">
        {threads.map((h) => (
          <li key={h.runId}>
            <button
              type="button"
              disabled={busy}
              className="w-full truncate rounded-lg px-3 py-2.5 text-left text-[15px] hover:bg-foam disabled:text-basalt/60"
              onClick={() => {
                menu.current?.removeAttribute("open");
                router.push("/");
                void openThread(h.threadId);
              }}
            >
              {h.title || "제목 없는 일정"}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
