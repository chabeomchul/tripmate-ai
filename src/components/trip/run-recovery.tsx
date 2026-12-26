"use client";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTripStore } from "@/stores/trip-store";

/** 끊긴 요청의 결과를 기다리지 않기로 한다. 재시도하면 서버 기록부터 다시 확인한다. */
export function StopWaiting() {
  const stop = useTripStore((s) => s.stopWaiting);
  return (
    <Button variant="outline" size="sm" className="ml-3" onClick={stop}>
      그만 기다리기
    </Button>
  );
}

/** 수정이 실패했을 때 할 수 있는 일. 세션이 사라졌다면 재시도 대신 새 일정을 권한다. */
export function EditRecovery() {
  const lost = useTripStore((s) => s.run.threadLost);
  const retry = useTripStore((s) => s.retry);
  const regenerate = useTripStore((s) => s.regenerate);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void (lost ? regenerate() : retry())}
    >
      <RefreshCw />
      {lost ? "같은 조건으로 새 일정 만들기" : "다시 시도"}
    </Button>
  );
}
