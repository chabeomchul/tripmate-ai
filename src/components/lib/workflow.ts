import type { Log, Trip } from "@/types";
import { ApiError } from "@/hooks/api";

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
export const nodeLabel = (name: string) =>
  name === "__end__" ? "종료" : (nodeInfo[name]?.label ?? name);

/** 연결이 끊긴 실행의 running 노드는 서버에서 어떻게 끝났는지 알 수 없다. */
export type NodeStatus = Log["status"] | "stopped";
export const stoppedLabel = "수신 중단(결과 모름)";
export const displayStatus = <S extends Log["status"] | undefined>(
  status: S,
  runFailed: boolean,
): S | "stopped" => (runFailed && status === "running" ? "stopped" : status);

/** retryCount는 노드 반복 횟수가 아니라 그래프 전체의 재조정 회차다. */
export const roundLabel = (retryCount: number) =>
  retryCount > 0 ? `재조정 ${retryCount}회차` : "";

/**
 * 화면의 context를 실제 LLM에 보냈다고 말할 수 있는지 실행 로그로 판단한다.
 * 토큰 사용 기록은 모델 응답이 있을 때만 남는다. 이전 일정을 복원한 실행의
 * context는 이번에 보낸 후보가 아니므로 제외한다.
 */
export const llmPlanned = ({
  executionLogs,
  restored,
}: Pick<Trip, "executionLogs" | "restored">) =>
  !restored &&
  executionLogs.some(
    (log) =>
      log.nodeName === "generateItinerary" &&
      (log.status === "success" || log.status === "warning") &&
      !!log.tokenUsage?.total,
  );

/** 세션이 만료(401)됐다면 새로 받은 뒤 한 번만 다시 시도한다. */
export async function withSession<T>(
  action: () => Promise<T>,
  renew: () => Promise<void>,
) {
  try {
    return await action();
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401)) throw e;
    await renew();
    return action();
  }
}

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

/**
 * 한 회차가 지나는 순서와 단계별 예상 시간(초). 실제 Claude로 한 번 잰 값이라 어림이다.
 * 재조정은 잰 적이 없어 요청 해석과 같게 둔다.
 */
const roundSteps = [
  { names: ["parseRequest", "reviseItinerary"], expected: 2.5 },
  { names: ["retrievePlaces"], expected: 15.5 },
  { names: ["rankPlaces"], expected: 0.5 },
  { names: ["generateItinerary"], expected: 46 },
  { names: ["buildSchedule"], expected: 0.5 },
  { names: ["calculateBudget"], expected: 0.5 },
  { names: ["validateItinerary"], expected: 0.5 },
  { names: ["finalizeItinerary", "requestUserAdjustment"], expected: 0.5 },
];
const roundSeconds = roundSteps.reduce((sum, step) => sum + step.expected, 0);
/**
 * 첫 회차는 0~96%, 재조정은 회차마다 남은 구간의 절반(96~98, 98~99…)을 쓴다.
 * 예상대로 걸리면 초안이 끝나기 직전에 약 85%가 되도록 stepShare와 함께 맞춘 값이다.
 */
const roundStart = (round: number) => (round ? 100 - 8 / 2 ** round : 0);
/** 진행 중인 단계를 채운 비율. 예상 시간에 약 0.9이고, 그 뒤로는 1에 닿지 않고 느려진다. */
const stepShare = (seconds: number, expected: number) =>
  (1 + (expected / seconds) ** 6) ** (-1 / 6);

/**
 * 일정 생성이 얼마나 왔는지 어림한 0 이상 100 미만의 값.
 * seconds는 마지막 이벤트를 받은 뒤 지난 시간이다. 예상보다 오래 걸리면 단계의 끝에 닿지 않고 느려진다.
 */
export function estimateProgress(logs: Log[], seconds: number) {
  const stepOf = (log: Log) =>
    roundSteps.findIndex((step) => step.names.includes(log.nodeName));
  const log = logs.filter((l) => stepOf(l) >= 0).at(-1);
  if (!log) return 0;
  const index = stepOf(log);
  const { expected } = roundSteps[index];
  const before = roundSteps
    .slice(0, index)
    .reduce((sum, step) => sum + step.expected, 0);
  const share = log.status === "running" ? stepShare(seconds, expected) : 1;
  const start = roundStart(log.retryCount);
  const width = roundStart(log.retryCount + 1) - start;
  return start + (width * (before + expected * share)) / roundSeconds;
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
