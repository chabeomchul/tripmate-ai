"use client";
import { elapsedLabel } from "@/components/lib/format";
import { useElapsed } from "@/hooks/use-elapsed";
import { useTripStore } from "@/stores/trip-store";

/** role="timer"는 매초 바뀌는 숫자를 화면 낭독기가 계속 읽지 않게 한다. */
export function RunTimer() {
  const startedAt = useTripStore((s) => s.run.startedAt);
  const active = useTripStore((s) => s.run.status === "streaming");
  const seconds = useElapsed(startedAt, active);
  return (
    <span role="timer" className="tabular-nums">
      {elapsedLabel(seconds)} 지남
    </span>
  );
}

/** 실행 중인 단계가 시작된 뒤 지난 시간. 서버와 시계가 다를 수 있어 이벤트를 받은 시각을 쓴다. */
export function StepTimer() {
  const eventAt = useTripStore((s) => s.run.lastEventAt);
  const seconds = useElapsed(eventAt, true);
  return <span role="timer">진행 중 {elapsedLabel(seconds)}</span>;
}
