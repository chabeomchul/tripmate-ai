"use client";
import {
  Circle,
  CircleCheck,
  CircleX,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { nodes } from "@/types";
import { localWaitHint } from "@/components/lib/ai-mode";
import { cn } from "@/components/lib/cn";
import { durationLabel } from "@/components/lib/format";
import {
  estimateProgress,
  nodeInfo,
  nodeLabel,
  summarizeNodes,
} from "@/components/lib/workflow";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { StopWaiting } from "./run-recovery";
import { RunTimer, StepTimer } from "./run-timer";
import { useElapsed } from "@/hooks/use-elapsed";
import { useTripStore } from "@/stores/trip-store";

// 조건에 따라 지나가지 않는 노드는 실제로 실행됐을 때만 보여 준다.
const conditional = new Set(["reviseItinerary", "requestUserAdjustment"]);

/** 서버가 보낸 노드 이벤트만으로 그린다. 이벤트가 없는 단계는 대기로 남는다. */
export function RunProgress() {
  const run = useTripStore((s) => s.run);
  const retry = useTripStore((s) => s.retry);
  const usesAi = useTripStore((s) => s.config && !s.config.mock);
  const localSearch = useTripStore(
    (s) => s.config?.embeddingProvider === "local",
  );
  // 수정 요청의 진행과 오류는 채팅(좁은 화면에서는 하단 막대)이 맡는다.
  if (run.request?.path !== "travel/generate") return null;
  if (run.status !== "streaming" && run.status !== "error") return null;

  const states = summarizeNodes(run.logs);
  const failed = run.status === "error";
  const latest = run.logs.at(-1);
  const searching =
    latest?.nodeName === "retrievePlaces" && latest.status === "running";
  const steps = [
    ...nodes.filter((name) => !conditional.has(name) || states.has(name)),
    ...[...states.keys()].filter((name) => !nodes.includes(name)),
  ];

  return (
    <section
      aria-label="일정 생성 진행 상황"
      className="mt-10 rounded-2xl border bg-foam p-5 sm:p-8"
    >
      {failed ? (
        <Notice
          tone="error"
          title={`‘${run.request?.label ?? "요청"}’ 작업을 끝내지 못했습니다`}
          action={
            <Button onClick={() => void retry()}>
              <RefreshCw />
              다시 시도
            </Button>
          }
        >
          {run.error}
        </Notice>
      ) : (
        <div>
          <div role="status">
            <h2 className="text-xl font-bold">
              {run.recovering
                ? "연결이 끊겨 서버에서 결과를 확인하고 있어요"
                : latest
                  ? (nodeInfo[latest.nodeName]?.friendly ?? latest.nodeName)
                  : "서버에 요청을 보냈어요"}
            </h2>
            {latest?.message && <p className="text-basalt">{latest.message}</p>}
          </div>
          <p className="mt-2 text-[15px]">
            <strong>
              <RunTimer />
            </strong>
            {run.recovering && <StopWaiting />}
            {usesAi && !run.recovering && (
              <span className="ml-2 text-basalt">
                실제 AI가 답하는 단계는 시간이 걸릴 수 있어요. 끝날 때까지 이
                화면을 열어 두세요.
              </span>
            )}
          </p>
          {localSearch && searching && !run.recovering && (
            <p className="mt-1 text-[15px] text-basalt">{localWaitHint}</p>
          )}
          {/* 다시 시도하며 결과를 찾는 중에는 받은 이벤트가 없어 진행 정도를 모른다. */}
          {(latest || !run.recovering) && <ProgressBar />}
        </div>
      )}
      <ol className="mt-6 grid gap-x-8 gap-y-1 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((name) => {
          const state = states.get(name);
          const status = state?.latest.status;
          const stopped = failed && status === "running";
          return (
            <li key={name} className="flex min-h-12 items-center gap-3">
              <StatusIcon status={stopped ? "error" : status} />
              <span className="min-w-0">
                <span
                  className={cn(
                    "block text-[15px] font-semibold",
                    !state && "font-normal text-basalt",
                  )}
                >
                  {nodeLabel(name)}
                </span>
                {state && (
                  <span className="block text-sm text-basalt tabular-nums">
                    {stopped ? (
                      "중단됨"
                    ) : status === "running" ? (
                      <StepTimer />
                    ) : (
                      durationLabel(state.totalMs)
                    )}
                    {state.executions > 1 && `, ${state.executions}번 실행`}
                    {state.retries > 0 && `, 재조정 ${state.retries}회차`}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** 예상 시간으로 어림한 진행 정도. 연결이 끊기면 그 자리에 멈추고 회색으로 바뀐다. */
function ProgressBar() {
  const { logs, lastEventAt, recovering, disconnectedAt } = useTripStore(
    (s) => s.run,
  );
  const seconds = useElapsed(lastEventAt, !recovering, disconnectedAt);
  const percent = estimateProgress(logs, seconds);
  // 정확한 값이 아니고 화면 낭독기가 매초 읽지 않도록 5% 단위로만 알린다.
  const rounded = Math.floor(percent / 5) * 5;
  return (
    <div className="mt-4 flex items-center gap-3">
      <div
        role="progressbar"
        aria-label="일정 생성 진행률"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={rounded}
        aria-valuetext={`약 ${rounded}%${recovering ? ", 결과 확인 중" : ""}`}
        className="h-2.5 flex-1 overflow-hidden rounded-full bg-line"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-1000 ease-linear",
            recovering ? "bg-basalt/50" : "bg-lagoon",
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span
        aria-hidden
        className="w-14 text-right text-sm text-basalt tabular-nums"
      >
        약 {rounded}%
      </span>
    </div>
  );
}

const icons = {
  running: {
    Icon: LoaderCircle,
    tone: "animate-spin text-sea",
    label: "진행 중",
  },
  success: { Icon: CircleCheck, tone: "text-lagoon", label: "완료" },
  warning: { Icon: TriangleAlert, tone: "text-tewak-deep", label: "주의" },
  error: { Icon: CircleX, tone: "text-danger", label: "오류" },
};
export function StatusIcon({ status }: { status?: keyof typeof icons }) {
  if (!status)
    return (
      <Circle
        className="size-5 shrink-0 text-basalt/40"
        role="img"
        aria-label="대기"
      />
    );
  const { Icon, tone, label } = icons[status];
  return (
    <Icon
      className={cn("size-5 shrink-0", tone)}
      role="img"
      aria-label={label}
    />
  );
}
