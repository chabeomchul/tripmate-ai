"use client";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { nodeLabel } from "@/components/lib/workflow";
import { Button } from "@/components/ui/button";
import { useTripStore } from "@/stores/trip-store";
import { RunTimer } from "./run-timer";

/** 좁은 화면에서는 채팅이 일정 아래에 있어, 수정 중인 상태를 일정 위에 붙여 보여 준다. */
export function RunStatusBar() {
  const run = useTripStore((s) => s.run);
  const retry = useTripStore((s) => s.retry);
  const revising = run.request && run.request.path !== "travel/generate";
  if (!revising || (run.status !== "streaming" && run.status !== "error"))
    return null;
  const latest = run.logs.at(-1);
  return (
    <div className="sticky bottom-3 z-20 mt-4 flex items-center gap-3 rounded-xl border bg-white p-3.5 text-sm shadow-panel lg:hidden">
      {run.status === "streaming" ? (
        <>
          <LoaderCircle
            className="size-5 shrink-0 animate-spin text-sea"
            aria-hidden
          />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{run.request?.label}</p>
            <p className="text-basalt">
              {latest ? nodeLabel(latest.nodeName) : "요청 전송"}, <RunTimer />
            </p>
          </div>
        </>
      ) : (
        <>
          <p className="min-w-0 flex-1 text-danger">{run.error}</p>
          <Button variant="outline" size="sm" onClick={() => void retry()}>
            <RefreshCw />
            다시 시도
          </Button>
        </>
      )}
    </div>
  );
}
