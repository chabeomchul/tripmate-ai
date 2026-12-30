"use client";
import { useState } from "react";
import { ChevronDown, LoaderCircle, LogOut, UserRound } from "lucide-react";
import { cn } from "@/components/lib/cn";
import { loginPath } from "@/components/lib/login";
import { Button } from "@/components/ui/button";
import {
  Dropdown,
  dropdownPanel,
  dropdownSummary,
} from "@/components/ui/dropdown";
import { useTripStore } from "@/stores/trip-store";

/** 로그인한 ID와 로그아웃. 로그인 기능이 꺼져 있으면 user가 없어 그리지 않는다. */
export function UserMenu() {
  const user = useTripStore((s) => s.config?.user);
  const logout = useTripStore((s) => s.logout);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!user) return null;

  async function leave() {
    setPending(true);
    setError(null);
    const failure = await logout();
    // 화면을 새로 읽어 검색 실험처럼 화면마다 따로 가진 내용까지 없앤다.
    if (!failure) return window.location.replace(loginPath);
    setPending(false);
    setError(failure);
  }
  return (
    <Dropdown>
      <summary className={dropdownSummary}>
        <UserRound className="size-4" aria-hidden />
        <span className="sr-only">로그인한 ID</span>
        <span className="max-w-32 truncate max-sm:sr-only">{user}</span>
        <ChevronDown className="size-4 max-sm:hidden" aria-hidden />
      </summary>
      <div tabIndex={-1} className={cn(dropdownPanel, "w-64")}>
        <p className="px-3 py-2 text-sm text-basalt">
          로그인한 ID
          <strong className="block text-[15px] text-ink wrap-anywhere">
            {user}
          </strong>
        </p>
        {error && (
          <p role="alert" className="px-3 pb-2 text-sm text-danger">
            로그아웃하지 못했습니다. {error}
          </p>
        )}
        {/* 누른 뒤 비활성화하면 초점이 사라져 목록이 닫히므로 aria로만 막는다. */}
        <Button
          variant="ghost"
          className="w-full justify-start px-3"
          aria-disabled={pending}
          onClick={() => {
            if (!pending) void leave();
          }}
        >
          {pending ? <LoaderCircle className="animate-spin" /> : <LogOut />}
          {pending ? "로그아웃하는 중" : "로그아웃"}
        </Button>
      </div>
    </Dropdown>
  );
}
