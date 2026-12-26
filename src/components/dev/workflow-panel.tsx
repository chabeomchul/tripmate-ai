"use client";
import { useState } from "react";
import { LoaderCircle, Play, RefreshCw } from "lucide-react";
import type { Log, Trip } from "@/types";
import { errorMessage, getJson } from "@/hooks/api";
import { cn } from "@/components/lib/cn";
import { durationLabel } from "@/components/lib/format";
import { logsRemoved } from "@/components/lib/history";
import {
  displayStatus,
  nodeLabel,
  roundLabel,
  stoppedLabel,
  sumTokens,
} from "@/components/lib/workflow";
import { Button } from "@/components/ui/button";
import { controlClass, Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { useTripStore } from "@/stores/trip-store";
import { NodeInspector } from "./node-inspector";
import { RunStatusIcon } from "./run-status-icon";
import { WorkflowGraph } from "./workflow-graph";

const LIVE = "live";
type Saved =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; trip: Trip };

export function WorkflowPanel() {
  const run = useTripStore((s) => s.run);
  const config = useTripStore((s) => s.config);
  const generate = useTripStore((s) => s.generate);
  const retry = useTripStore((s) => s.retry);
  const [chosen, setSource] = useState(LIVE);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [nodeName, setNodeName] = useState<string | null>(null);
  const [executionId, setExecutionId] = useState<string | null>(null);

  async function open(id: string) {
    setSource(id);
    setExecutionId(null);
    if (id === LIVE) return;
    const item = config?.history.find((h) => h.runId === id);
    if (item && logsRemoved(item)) return setSaved(null);
    setSaved({ status: "loading" });
    let next: Saved;
    try {
      next = { status: "ready", trip: await getJson<Trip>(`workflow/${id}`) };
    } catch (e) {
      next = { status: "error", error: errorMessage(e) };
    }
    // 응답을 기다리는 동안 다른 기록을 골랐다면 늦게 온 결과는 버린다.
    setSource((current) => {
      if (current === id) setSaved(next);
      return current;
    });
  }
  function start(action: () => Promise<void>) {
    void open(LIVE);
    void action();
  }

  // 보던 실행 기록의 일정이 삭제되면 실시간으로 돌아간다.
  const item = config?.history.find((h) => h.runId === chosen);
  const source = item ? chosen : LIVE;
  const live = !item;
  const logs: Log[] = live
    ? run.logs
    : saved?.status === "ready"
      ? saved.trip.executionLogs
      : [];
  const removed =
    !!item &&
    saved?.status !== "loading" &&
    saved?.status !== "error" &&
    logsRemoved(item, saved?.trip.executionLogs);
  const tokens = sumTokens(logs);
  const busy = run.status === "streaming";
  const failed = live && run.status === "error";
  const executions = nodeName
    ? logs.filter((l) => l.nodeName === nodeName)
    : [];
  const current =
    executions.find((l) => l.nodeExecutionId === executionId) ??
    executions.at(-1);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <Field id="run-select" label="실행 기록" className="w-full sm:w-80">
          <select
            id="run-select"
            className={controlClass}
            value={source}
            onChange={(e) => void open(e.target.value)}
          >
            <option value={LIVE}>
              실시간{run.request ? `: ${run.request.label}` : ""}
            </option>
            {config?.history.map((h) => (
              <option key={h.runId} value={h.runId}>
                {h.title || "제목 없는 실행"} ({h.runId.slice(0, 8)})
                {logsRemoved(h) && ", 로그 없음"}
              </option>
            ))}
          </select>
        </Field>
        <Button
          disabled={busy || !config?.configured}
          onClick={() => start(generate)}
        >
          {busy ? <LoaderCircle className="animate-spin" /> : <Play />}
          {busy ? "실행 중" : "현재 여행 조건으로 실행"}
        </Button>
      </div>

      {failed && (
        <Notice
          tone="error"
          title="실행이 중단됐습니다"
          action={
            <Button variant="outline" size="sm" onClick={() => start(retry)}>
              <RefreshCw />
              다시 시도
            </Button>
          }
        >
          {run.error}
        </Notice>
      )}
      {!live && saved?.status === "error" && (
        <Notice tone="error" title="실행 기록을 열지 못했습니다">
          {saved.error}
        </Notice>
      )}
      {!live && saved?.status === "loading" && (
        <p role="status" className="text-basalt">
          실행 기록을 불러오는 중입니다.
        </p>
      )}

      {/* 로그가 없는 그래프는 모든 노드가 대기로 보이므로 그리지 않는다. */}
      {removed ? (
        <div role="status">
          <Notice title="오래된 실행이라 로그를 지웠습니다">
            일정마다 최근 실행의 로그만 남깁니다. 이 실행은 정상적으로 끝났고
            일정은 저장되어 있지만, 노드별 기록과 검색 원본은 볼 수 없습니다.
          </Notice>
        </div>
      ) : (
        <WorkflowGraph
          logs={logs}
          selected={nodeName}
          failed={failed}
          onSelect={(name) => {
            setNodeName(name);
            setExecutionId(null);
          }}
        />
      )}

      {removed ? null : !logs.length ? (
        <p className="text-basalt">
          아직 받은 실행 기록이 없습니다. 위 버튼으로 실행하거나 지난 실행을
          고르면 노드별 기록이 채워집니다.
        </p>
      ) : (
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <section>
            <h3 className="text-lg font-bold">실행 순서</h3>
            <p className="mt-0.5 text-sm text-basalt tabular-nums">
              {tokens.total
                ? `토큰 ${tokens.total.toLocaleString()}개 (입력 ${tokens.input.toLocaleString()}, 출력 ${tokens.output.toLocaleString()})`
                : "이 실행에는 토큰 사용 기록이 없습니다."}
            </p>
            <ExecutionList
              logs={logs}
              failed={failed}
              selected={current?.nodeExecutionId}
              onSelect={(log) => {
                setNodeName(log.nodeName);
                setExecutionId(log.nodeExecutionId);
              }}
            />
          </section>
          {current ? (
            <NodeInspector
              log={current}
              failed={failed}
              executions={executions}
              onSelect={setExecutionId}
            />
          ) : (
            <p className="rounded-2xl border border-dashed p-8 text-basalt">
              {nodeName
                ? `‘${nodeLabel(nodeName)}’ 노드는 이 실행에서 지나가지 않았습니다.`
                : "그래프나 실행 순서에서 노드를 고르면 입력, 출력과 상태 변화를 볼 수 있습니다."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

type ListProps = {
  logs: Log[];
  failed: boolean;
  selected?: string;
  onSelect: (log: Log) => void;
};
/** 막대의 시작 위치와 길이는 startedAt과 durationMs를 그대로 옮긴 것이다. */
function ExecutionList({ logs, failed, selected, onSelect }: ListProps) {
  const begin = Math.min(...logs.map((l) => Date.parse(l.startedAt)));
  const end = Math.max(
    ...logs.map((l) => Date.parse(l.startedAt) + (l.durationMs ?? 0)),
  );
  const span = Math.max(1, end - begin);
  return (
    <ol className="mt-3 divide-y rounded-xl border">
      {logs.map((log) => (
        <li key={log.nodeExecutionId}>
          <button
            type="button"
            aria-current={selected === log.nodeExecutionId || undefined}
            onClick={() => onSelect(log)}
            className={cn(
              "w-full px-3.5 py-2.5 text-left hover:bg-foam",
              selected === log.nodeExecutionId && "bg-shallow hover:bg-shallow",
            )}
          >
            <span className="flex items-center gap-2.5">
              <RunStatusIcon status={displayStatus(log.status, failed)} />
              <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">
                {nodeLabel(log.nodeName)}
                {log.retryCount > 0 && (
                  <span className="ml-2 text-sm font-normal text-tewak-deep">
                    {roundLabel(log.retryCount)}
                  </span>
                )}
              </span>
              <span className="text-sm tabular-nums">
                {displayStatus(log.status, failed) === "stopped"
                  ? stoppedLabel
                  : durationLabel(log.durationMs)}
              </span>
            </span>
            <span
              className="relative mt-1.5 ml-7.5 block h-1.5 rounded-full bg-line/50"
              aria-hidden
            >
              <span
                className="absolute h-full min-w-1 rounded-full bg-lagoon"
                style={{
                  left: `${Math.min(98, ((Date.parse(log.startedAt) - begin) / span) * 100)}%`,
                  width: `${((log.durationMs ?? 0) / span) * 100}%`,
                }}
              />
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}
