import type { RunnableConfig } from "@langchain/core/runnables";
import type { Log } from "@/types";
import { publicError, type Recorder, type Usage } from "@/lib/ai/models";
import type { ToolRecord } from "@/lib/tools";
import type { State, Update } from "./state";

export type RunContext = {
  runId: string;
  emit: (log: Log) => void;
  logs: Log[];
};
// emit 함수는 체크포인트에 저장할 수 없으므로 상태가 아닌 실행별 보관함에 둔다.
const runs = new Map<string, RunContext>();
export function openRun(context: RunContext) {
  runs.set(context.runId, context);
}
export function closeRun(runId: string) {
  runs.delete(runId);
}

export type NodeResult = {
  update: Update;
  output: unknown;
  message: string;
  warning?: boolean;
};
export type NodeWork = (
  state: State,
  recorder: Recorder,
) => Promise<NodeResult>;
export type Route = { nextNode: string; reason: string };

/** 로그가 읽기 쉽도록 장소와 일정 객체를 핵심 값으로 줄인다. */
export function brief(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(brief);
  if (!value || typeof value !== "object") return value;
  const o = value as Record<string, unknown>;
  if ("latitude" in o) return { id: o.id, name: o.name };
  if ("place" in o && "arrival" in o)
    return `${o.arrival}~${o.departure} ${(o.place as { name: string }).name}`;
  if ("hits" in o && "raw" in o)
    return {
      queries: o.queries,
      raw: (o.raw as unknown[]).length,
      hits: (o.hits as unknown[]).length,
      model: o.model,
    };
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, brief(v)]));
}
function diff(state: State, update: Update) {
  return Object.fromEntries(
    Object.entries(update)
      // committed는 다른 필드의 복사본이라 중복 출력하지 않는다.
      .filter(([key]) => key !== "committed")
      .map(([key, after]) => [
        key,
        { before: brief(state[key as keyof State]), after: brief(after) },
      ])
      .filter(([, v]) => {
        const { before, after } = v as { before: unknown; after: unknown };
        return JSON.stringify(before) !== JSON.stringify(after);
      }),
  );
}
/** 노드의 실제 시작·종료·실패 시점에 로그를 발행하도록 감싼다. */
export function observed(
  nodeName: string,
  inputKeys: (keyof State)[],
  work: NodeWork,
  route: (state: State) => Route,
) {
  return async (state: State, config: RunnableConfig): Promise<Update> => {
    const run = runs.get(config.configurable?.run_key);
    if (!run) throw new Error("실행 정보를 찾을 수 없습니다.");
    const tools: ToolRecord[] = [];
    let tokenUsage: Usage | undefined;
    const startedAt = new Date().toISOString();
    const start = performance.now();
    const base: Log = {
      runId: run.runId,
      nodeExecutionId: crypto.randomUUID(),
      nodeName,
      status: "running",
      startedAt,
      input: Object.fromEntries(inputKeys.map((k) => [k, brief(state[k])])),
      // 수정 노드가 회차를 시작하므로 자신이 만드는 회차로 적는다.
      retryCount:
        nodeName === "parseRequest"
          ? 0
          : state.retryCount + Number(nodeName === "reviseItinerary"),
    };
    run.emit(base);
    function finish(entry: Partial<Log>) {
      const log: Log = {
        ...base,
        durationMs: Math.round(performance.now() - start),
        tools,
        tokenUsage,
        ...entry,
      };
      run!.logs.push(log);
      run!.emit(log);
    }
    try {
      const result = await work(state, {
        tool: (record) => tools.push(record),
        usage: (u) => {
          tokenUsage = {
            input: (tokenUsage?.input ?? 0) + u.input,
            output: (tokenUsage?.output ?? 0) + u.output,
            total: (tokenUsage?.total ?? 0) + u.total,
          };
        },
      });
      const next = route({ ...state, ...result.update });
      finish({
        status: result.warning ? "warning" : "success",
        output: brief(result.output),
        stateDiff: diff(state, result.update),
        nextNode: next.nextNode,
        branchReason: next.reason,
        message: result.message,
      });
      return result.update;
    } catch (error) {
      finish({ status: "error", message: publicError(error) });
      throw error;
    }
  };
}
