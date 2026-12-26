import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { Log, RequestInput, Trip } from "@/types";
import { assertValidSettings, PublicError } from "@/lib/ai/models";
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
  tripMemory?: { saver: MemorySaver; threads: Map<string, Set<string>> };
};
const checkpoints = (shared.tripMemory ??= {
  saver: new MemorySaver(),
  threads: new Map(),
});
/** 세션이 만료될 때 대화도 함께 지운다. 따로 만료하면 화면에 있는 여행을 바꿀 수 없게 된다. */
export async function forgetSession(sessionId: string) {
  const threads = checkpoints.threads.get(sessionId) ?? [];
  checkpoints.threads.delete(sessionId);
  for (const thread of threads) await checkpoints.saver.deleteThread(thread);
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

/**
 * 요청 하나를 그래프로 실행한다. 노드가 실패하면 오류를 그대로 던진다.
 * signal이 중단되면 진행 중인 LLM 호출까지 멈추고 signal의 reason을 던진다.
 */
export async function runTrip({
  input,
  sessionId,
  threadId,
  runId,
  emit,
  signal,
}: {
  input: RequestInput;
  sessionId: string;
  threadId: string;
  runId: string;
  emit: (log: Log) => void;
  signal?: AbortSignal;
}): Promise<Trip> {
  assertValidSettings();
  // 세션까지 키에 포함해 다른 사용자가 같은 threadId를 알아도 상태를 공유하지 않는다.
  const thread = `${sessionId}:${threadId}`;
  const threads = checkpoints.threads.get(sessionId) ?? new Set();
  checkpoints.threads.set(sessionId, threads.add(thread));
  const logs: Log[] = [];
  openRun({ runId, emit, logs });
  try {
    const config = { configurable: { thread_id: thread, run_key: runId } };
    const saved = await graph.getState(config);
    const before =
      "threadId" in input ? (saved.values as State).committed : null;
    if ("threadId" in input && !before)
      throw new PublicError(
        "저장된 여행이 만료되었습니다. 여행을 다시 생성하세요.",
      );
    const state = (await graph.invoke(
      { input },
      {
        ...config,
        recursionLimit: 15 + maxRetries() * 7,
        // 요청이 끝날 때만 저장해 단계마다 검색 결과 사본이 쌓이지 않게 한다.
        durability: "exit",
        // LangGraph가 노드 안의 모델 호출에도 같은 signal을 물려준다.
        signal,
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
  } catch (error) {
    if (!signal?.aborted) throw error;
    // LangGraph는 노드를 기다리지 않고 끝난다. 멈춘 노드가 중단 로그를 남길 틈을 준다.
    await new Promise((done) => setImmediate(done));
    throw signal.reason;
  } finally {
    closeRun(runId);
  }
}
