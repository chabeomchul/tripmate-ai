"use client";
import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { loginPath, loginUrl } from "@/components/lib/login";
import { Button } from "@/components/ui/button";
import { useTripStore } from "@/stores/trip-store";

const here = () => loginUrl(window.location.pathname + window.location.search);

/** API가 로그인을 요구하면 쓰던 화면에서는 먼저 알리고, 막 연 화면에서는 바로 보낸다. */
export function LoginGate() {
  const required = useTripStore((s) => s.loginRequired);
  const started = useTripStore((s) => !!s.config);
  const path = usePathname();
  const router = useRouter();
  const active = required && path !== loginPath;
  useEffect(() => {
    if (active && !started) router.replace(here());
  }, [active, started, router]);
  return active && started ? <ExpiredDialog /> : null;
}

function ExpiredDialog() {
  const router = useRouter();
  const dismiss = useTripStore((s) => s.dismissLogin);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="expired-title"
      aria-describedby="expired-detail"
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border bg-white p-5 text-ink shadow-panel backdrop:bg-ink/40"
      onClose={dismiss}
    >
      <h2 id="expired-title" className="text-lg font-bold">
        다시 로그인해 주세요
      </h2>
      <p id="expired-detail" className="mt-2 text-[15px]">
        로그인이 만료되었습니다. 입력한 여행 조건과 채팅, 보고 있던 일정은 이
        탭에 남아 있으니 같은 ID로 로그인하면 이어서 할 수 있습니다.
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="outline" onClick={() => dialog.current?.close()}>
          닫기
        </Button>
        {/* 화면을 새로 읽지 않고 이동해야 입력하던 내용이 남는다. */}
        <Button autoFocus onClick={() => router.push(here())}>
          로그인하러 가기
        </Button>
      </div>
    </dialog>
  );
}
