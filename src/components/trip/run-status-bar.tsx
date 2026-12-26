"use client";
import { LoaderCircle } from "lucide-react";
import { nodeLabel } from "@/components/lib/workflow";
import { useTripStore } from "@/stores/trip-store";
import { EditRecovery, StopWaiting } from "./run-recovery";
import { RunTimer } from "./run-timer";

/** 좁은 화면에서는 채팅이 일정 아래에 있어, 수정 상태와 오류를 화면 아래에 붙여 보여 준다. */
export function RunStatusBar() {
  const run = useTripStore((s) => s.run);
  const editing = run.request && run.request.path !== "travel/generate";
  if (!editing || (run.status !== "streaming" && run.status !== "error"))
    return null;
  const latest = run.logs.at(-1);
  return (
    <div className="sticky bottom-3 z-20 mt-4 rounded-xl border bg-white p-3.5 text-sm shadow-panel lg:hidden">
      {run.status === "streaming" ? (
        <div className="flex items-center gap-3">
          <LoaderCircle
            className="size-5 shrink-0 animate-spin text-sea"
            aria-hidden
          />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{run.request?.label}</p>
            <p className="text-basalt">
              {run.recovering
                ? "연결이 끊겨 결과 확인 중"
                : latest
                  ? nodeLabel(latest.nodeName)
                  : "요청 전송"}
              , <RunTimer />
            </p>
          </div>
          {run.recovering && <StopWaiting />}
        </div>
      ) : (
        <div role="alert" className="space-y-2.5">
          <p className="text-danger">{run.error}</p>
          <EditRecovery />
        </div>
      )}
    </div>
  );
}
