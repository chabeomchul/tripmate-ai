import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { Log, RequestInput, Trip } from "@/types";
import { closeRun, observed, openRun, type Route } from "./logging";
import * as work from "./nodes";
import { maxRetries, TripState, type State } from "./state";

function afterValidation(state: State): Route {
  const { isValid, retryCount } = state;
  const max = maxRetries();
  if (isValid)
    return { nextNode: "finalizeItinerary", reason: "검증 문제가 없어 확정" };
  if (retryCount < max)
    return {
      nextNode: "reviseItinerary",
      reason: `검증 실패, 재조정 ${retryCount}/${max}회 사용`,
    };
  return {
    nextNode: "requestUserAdjustment",
    reason: `재조정 한도 ${max}회를 모두 사용`,
  };
}
function afterParsing(state: State): Route {
  // 요청 해석이 끝난 시점의 오류는 최소 비용이 예산을 넘는 경우뿐이다.
  return state.validationErrors.length
    ? {
        nextNode: "requestUserAdjustment",
        reason: "최소 비용이 예산을 넘어 재조정으로 해결할 수 없음",
      }
    : { nextNode: "retrievePlaces", reason: "계획 가능한 조건" };
}
const to =
  (nextNode: string, reason = "고정된 다음 단계") =>
  (): Route => ({ nextNode, reason });

// 개발 서버가 모듈을 다시 읽어도 대화가 끊기지 않도록 저장소를 전역에 하나만 둔다.
const shared = globalThis as typeof globalThis & {
  tripCheckpoints?: { saver: MemorySaver; used: Map<string, number> };
};
const checkpoints = (shared.tripCheckpoints ??= {
  saver: new MemorySaver(),
  used: new Map(),
});
const day = 86400000;
async function forgetOldThreads(now: number) {
  for (const [thread, time] of checkpoints.used)
    if (now - time > day) {
      checkpoints.used.delete(thread);
      await checkpoints.saver.deleteThread(thread);
    }
}

export const graph = new StateGraph(TripState)
  .addNode(
    "parseRequest",
    observed("parseRequest", ["input"], work.parseRequest, afterParsing),
  )
  .addNode(
    "retrievePlaces",
    observed(
      "retrievePlaces",
      ["preferences", "constraints", "strategy", "needsPlanning"],
      work.retrievePlaces,
      to("rankPlaces"),
    ),
  )
  .addNode(
    "rankPlaces",
    observed(
      "rankPlaces",
      ["search", "constraints", "locks"],
      work.rankPlaces,
      to("generateItinerary"),
    ),
  )
  .addNode(
    "generateItinerary",
    observed(
      "generateItinerary",
      ["context", "draft", "locks", "editDays", "strategy", "needsPlanning"],
      work.generateItinerary,
      to("buildSchedule"),
    ),
  )
  .addNode(
    "buildSchedule",
    observed(
      "buildSchedule",
      ["draft", "hotel"],
      work.buildSchedule,
      to("calculateBudget"),
    ),
  )
  .addNode(
    "calculateBudget",
    observed(
      "calculateBudget",
      ["itinerary", "hotel"],
      work.calculateBudget,
      to("validateItinerary"),
    ),
  )
  .addNode(
    "validateItinerary",
    observed(
      "validateItinerary",
      ["itinerary", "budget", "constraints", "locks", "scheduleErrors"],
      work.validateItinerary,
      afterValidation,
    ),
  )
  .addNode(
    "reviseItinerary",
    observed(
      "reviseItinerary",
      ["validationErrors", "itinerary", "budget"],
      work.reviseItinerary,
      to("retrievePlaces", "실패 원인에 맞춰 다시 검색"),
    ),
  )
  .addNode(
    "finalizeItinerary",
    observed(
      "finalizeItinerary",
      ["itinerary", "budget"],
      work.finalizeItinerary,
      to(END, "완료"),
    ),
  )
  .addNode(
    "requestUserAdjustment",
    observed(
      "requestUserAdjustment",
      ["validationErrors", "budget"],
      work.requestUserAdjustment,
      to(END, "사용자 조정 필요"),
    ),
  )
  .addEdge(START, "parseRequest")
  .addConditionalEdges(
    "parseRequest",
    (state: State) => afterParsing(state).nextNode as "retrievePlaces",
    ["retrievePlaces", "requestUserAdjustment"],
  )
  .addEdge("retrievePlaces", "rankPlaces")
  .addEdge("rankPlaces", "generateItinerary")
  .addEdge("generateItinerary", "buildSchedule")
  .addEdge("buildSchedule", "calculateBudget")
  .addEdge("calculateBudget", "validateItinerary")
  .addConditionalEdges(
    "validateItinerary",
    (state: State) => afterValidation(state).nextNode as "finalizeItinerary",
    ["finalizeItinerary", "reviseItinerary", "requestUserAdjustment"],
  )
  .addEdge("reviseItinerary", "retrievePlaces")
  .addEdge("finalizeItinerary", END)
  .addEdge("requestUserAdjustment", END)
  .compile({ checkpointer: checkpoints.saver });

/** 요청 하나를 그래프로 실행한다. 노드가 실패하면 오류를 그대로 던진다. */
export async function runTrip({
  input,
  sessionId,
  threadId,
  runId,
  emit,
}: {
  input: RequestInput;
  sessionId: string;
  threadId: string;
  runId: string;
  emit: (log: Log) => void;
}): Promise<Trip> {
  const now = Date.now();
  await forgetOldThreads(now);
  // 세션까지 키에 포함해 다른 사용자가 같은 threadId를 알아도 상태를 공유하지 않는다.
  const thread = `${sessionId}:${threadId}`;
  checkpoints.used.set(thread, now);
  const logs: Log[] = [];
  openRun({ runId, emit, logs });
  try {
    const config = { configurable: { thread_id: thread, run_key: runId } };
    const saved = await graph.getState(config);
    const before =
      "threadId" in input ? (saved.values as State).committed : null;
    const state = (await graph.invoke(
      { input },
      {
        ...config,
        recursionLimit: 15 + maxRetries() * 7,
        // 요청이 끝날 때만 저장해 단계마다 검색 결과 사본이 쌓이지 않게 한다.
        durability: "exit",
      },
    )) as State;
    const result = state.committed!;
    return {
      threadId,
      runId,
      preferences: result.preferences,
      userRequest: state.userRequest,
      search: result.search,
      context: result.context,
      itinerary: result.itinerary,
      previousItinerary: before?.itinerary ?? [],
      lockedPlaceIds: result.locks,
      hotel: result.hotel ?? undefined,
      budgetSummary: result.budget,
      previousBudget: before?.budget,
      validationErrors: state.validationErrors,
      isValid: state.isValid,
      restored: !state.isValid && !!before?.isValid,
      retryCount: state.retryCount,
      executionLogs: logs,
      finalResponse: state.finalResponse,
    };
  } finally {
    closeRun(runId);
  }
}
