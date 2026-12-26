"use client";
import { useEffect } from "react";
import { useTripStore } from "@/stores/trip-store";

/** 화면이 열리면 다른 API보다 먼저 설정을 불러 세션을 준비한다. */
export function useAppConfig() {
  const config = useTripStore((s) => s.config);
  const error = useTripStore((s) => s.configError);
  const loadConfig = useTripStore((s) => s.loadConfig);
  useEffect(() => {
    if (!useTripStore.getState().config) void loadConfig();
  }, [loadConfig]);
  return { config, error, reload: loadConfig };
}
