"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { loginFailure, safeNext } from "@/components/lib/login";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { useTripStore } from "@/stores/trip-store";

const nextPath = () =>
  safeNext(new URLSearchParams(window.location.search).get("next"));

export function LoginForm() {
  const router = useRouter();
  const login = useTripStore((s) => s.login);
  const loadConfig = useTripStore((s) => s.loadConfig);
  const serverError = useTripStore((s) => s.configError);
  const [failure, setFailure] = useState<ReturnType<
    typeof loginFailure
  > | null>(null);
  const [missing, setMissing] = useState({ id: false, password: false });
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const focus = (name: string) =>
    form.current?.querySelector<HTMLInputElement>(`[name=${name}]`)?.focus();

  // 이미 로그인했거나 로그인 기능이 꺼져 있으면 이 화면에 머물 이유가 없다.
  useEffect(() => {
    void loadConfig().then(() => {
      const { config, configError, loginRequired } = useTripStore.getState();
      if (config && !configError && !loginRequired) router.replace(nextPath());
    });
  }, [loadConfig, router]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    // 비밀번호 관리자가 채운 값도 놓치지 않도록 제출하는 순간 입력 칸에서 읽는다.
    const data = new FormData(e.currentTarget);
    const id = String(data.get("id")).trim();
    const password = String(data.get("password"));
    setMissing({ id: !id, password: !password });
    setFailure(null);
    if (!id || !password) return focus(id ? "password" : "id");
    setVisible(false);
    setPending(true);
    try {
      await login(id, password);
    } catch (error) {
      setFailure(loginFailure(error));
      setPending(false);
      focus("password");
      return;
    }
    router.replace(nextPath());
    // 로그인하기 전에 미리 받아 둔 화면은 /login으로 돌려보내므로 버린다.
    router.refresh();
  }

  const shown =
    failure ??
    (serverError && {
      title: "서버 상태를 확인하지 못했습니다",
      detail: serverError,
    });
  return (
    <div className="mx-auto max-w-md px-4 pt-12 sm:px-6 sm:pt-20">
      <h1 className="text-3xl font-extrabold">로그인</h1>
      <p className="mt-1.5 text-basalt">
        받은 ID와 비밀번호로 로그인하면 저장한 일정을 이어서 볼 수 있습니다.
      </p>
      {/* 스크립트가 준비되기 전에 제출해도 비밀번호가 주소에 남지 않도록 post로 둔다. */}
      <form
        ref={form}
        method="post"
        noValidate
        aria-label="로그인"
        className="mt-8 space-y-5"
        onSubmit={(e) => void submit(e)}
      >
        {shown && (
          <Notice tone="error" title={shown.title}>
            {shown.detail}
          </Notice>
        )}
        <Field
          id="login-id"
          label="ID"
          error={missing.id ? "ID를 입력하세요." : undefined}
        >
          <Input
            id="login-id"
            name="id"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-required
            aria-invalid={missing.id}
            aria-describedby={missing.id ? "login-id-note" : undefined}
          />
        </Field>
        <Field
          id="login-password"
          label="비밀번호"
          error={missing.password ? "비밀번호를 입력하세요." : undefined}
        >
          <div className="relative">
            <Input
              id="login-password"
              name="password"
              type={visible ? "text" : "password"}
              autoComplete="current-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="pr-12"
              aria-required
              aria-invalid={missing.password}
              aria-describedby={
                missing.password ? "login-password-note" : undefined
              }
            />
            <Button
              variant="ghost"
              size="icon"
              className="absolute top-0 right-0"
              aria-label="비밀번호 보기"
              aria-pressed={visible}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOff /> : <Eye />}
            </Button>
          </div>
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={pending}>
          {pending && <LoaderCircle className="animate-spin" />}
          {pending ? "로그인하는 중" : "로그인"}
        </Button>
      </form>
    </div>
  );
}
