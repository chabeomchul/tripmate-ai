"use client";
import { useCallback, useSyncExternalStore } from "react";

const currentSecond = () => Math.floor(Date.now() / 1000);

/** 시작 시각부터 지난 초. active인 동안에만 1초마다 다시 그린다. */
export function useElapsed(startedAt: number | undefined, active: boolean) {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!active) return () => {};
      const timer = setInterval(notify, 1000);
      return () => clearInterval(timer);
    },
    [active],
  );
  const now = useSyncExternalStore(subscribe, currentSecond, () => 0);
  return startedAt === undefined
    ? 0
    : Math.max(0, now - Math.floor(startedAt / 1000));
}
