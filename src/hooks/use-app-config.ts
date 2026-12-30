"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { loginPath } from "@/components/lib/login";
import { useTripStore } from "@/stores/trip-store";

/** 화면이 열리면 다른 API보다 먼저 설정을 불러 세션을 준비한다. 로그인 화면은 스스로 확인한다. */
export function useAppConfig() {
  const config = useTripStore((s) => s.config);
  const error = useTripStore((s) => s.configError);
  const loadConfig = useTripStore((s) => s.loadConfig);
  const path = usePathname();
  useEffect(() => {
    if (path !== loginPath && !useTripStore.getState().config)
      void loadConfig();
  }, [loadConfig, path]);
  return { config, error, reload: loadConfig };
}
