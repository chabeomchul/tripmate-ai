import type { Log } from "@/types";

export const nodeInfo: Record<string, { label: string; friendly: string }> = {
  parseRequest: { label: "요청 해석", friendly: "여행 조건을 읽고 있어요" },
  retrievePlaces: {
    label: "장소 검색",
    friendly: "어울리는 장소를 찾고 있어요",
  },
  rankPlaces: {
    label: "후보 정렬",
    friendly: "취향에 맞게 순서를 정하고 있어요",
  },
  generateItinerary: {
    label: "일정 초안",
    friendly: "날짜별로 장소를 고르고 있어요",
  },
  buildSchedule: {
    label: "시간표 계산",
    friendly: "이동과 도착 시각을 계산하고 있어요",
  },
  calculateBudget: {
    label: "비용 계산",
    friendly: "예상 비용을 더하고 있어요",
  },
  validateItinerary: {
    label: "조건 검증",
    friendly: "예산과 영업시간을 확인하고 있어요",
  },
  reviseItinerary: {
    label: "일정 수정",
    friendly: "맞지 않는 부분을 고치고 있어요",
  },
  finalizeItinerary: { label: "일정 완성", friendly: "일정을 정리하고 있어요" },
  requestUserAdjustment: {
    label: "조건 조정 요청",
    friendly: "조정할 조건을 정리하고 있어요",
  },
};
export const nodeLabel = (name: string) => nodeInfo[name]?.label ?? name;

/** 같은 실행의 running → success 이벤트는 새 줄이 아니라 기존 항목을 갱신한다. */
export function upsertLog(logs: Log[], next: Log) {
  const index = logs.findIndex(
    (log) => log.nodeExecutionId === next.nodeExecutionId,
  );
  if (index < 0) return [...logs, next];
  const copy = [...logs];
  copy[index] = { ...copy[index], ...next };
  return copy;
}

export type NodeState = {
  latest: Log;
  executions: number;
  totalMs: number;
  retries: number;
};

/** 노드 하나가 재시도로 여러 번 실행될 수 있어 노드별로 묶어 집계한다. */
export function summarizeNodes(logs: Log[]) {
  const map = new Map<string, NodeState>();
  for (const log of logs) {
    const before = map.get(log.nodeName);
    map.set(log.nodeName, {
      latest: log,
      executions: (before?.executions ?? 0) + 1,
      totalMs: (before?.totalMs ?? 0) + (log.durationMs ?? 0),
      retries: Math.max(before?.retries ?? 0, log.retryCount),
    });
  }
  return map;
}

export function sumTokens(logs: Log[]) {
  return logs.reduce(
    (sum, { tokenUsage: t }) =>
      t
        ? {
            input: sum.input + t.input,
            output: sum.output + t.output,
            total: sum.total + t.total,
          }
        : sum,
    { input: 0, output: 0, total: 0 },
  );
}

export type StateChange = {
  key: string;
  paired: boolean;
  before?: unknown;
  after: unknown;
};

/** { 필드: { before, after } } 형식이면 전후를 나누고, 아니면 받은 값을 그대로 둔다. */
export function readStateDiff(diff: unknown): StateChange[] {
  if (diff === null || diff === undefined) return [];
  if (typeof diff !== "object" || Array.isArray(diff))
    return [{ key: "변경 내용", paired: false, after: diff }];
  return Object.entries(diff).map(([key, value]) => {
    const paired =
      typeof value === "object" &&
      value !== null &&
      ("before" in value || "after" in value);
    return paired
      ? {
          key,
          paired,
          before: (value as { before?: unknown }).before,
          after: (value as { after?: unknown }).after,
        }
      : { key, paired, after: value };
  });
}
