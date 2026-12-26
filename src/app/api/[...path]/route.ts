import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  categories,
  preferences,
  change,
  type Trip,
  type RequestInput,
  type Log,
} from "@/types";
import { config } from "@/lib/config";
import { PublicError, publicError } from "@/lib/ai/models";
import { runTrip, takeCommitted } from "@/lib/graph";
import { places, search, ensureIndex } from "@/lib/rag";
import {
  addRun,
  deleteTrip,
  hasSavedTrips,
  readTrip,
  readTrips,
  safeJson,
  writeTrip,
  type SavedTrip,
} from "@/lib/storage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RunSummary = {
  runId: string;
  threadId: string;
  title: string;
  savedAt: string;
  /** 오래된 실행은 로그를 지우고 일정만 남긴다. */
  hasLogs: boolean;
};
/** 일정의 원본은 파일이다. 메모리에는 목록과 아직 저장하지 못한 일정만 둔다. */
type Session = {
  history: Map<string, RunSummary[]>;
  unsaved: Map<string, { saved: SavedTrip; warning: string }>;
  /** 읽지 못한 파일에 대한 안내 */
  damaged: string[];
  busy: boolean;
  timestamp: number;
};
const shared = globalThis as typeof globalThis & {
  tripSessions?: Map<string, Session>;
};
const sessions = (shared.tripSessions ??= new Map<string, Session>());
/** 화면이 결과를 기다리는 한도와 같은 값 */
const runMinutes = 5;
const maxRuns = 3;
const summaries = ({ threadId, runs }: SavedTrip): RunSummary[] =>
  runs.map(({ savedAt, trip }) => ({
    runId: trip.runId,
    threadId,
    title: trip.userRequest || trip.preferences.startDate,
    savedAt,
    hasLogs: trip.executionLogs.length > 0,
  }));
/** 파일에서 목록을 다시 읽는다. 저장하지 못한 일정은 메모리의 것이 최신이다. */
function loadHistory(id: string, s: Session) {
  const { trips, warnings } = readTrips(id);
  s.damaged = warnings;
  s.history = new Map(
    [...trips, ...[...s.unsaved.values()].map((v) => v.saved)].map((saved) => [
      saved.threadId,
      summaries(saved),
    ]),
  );
}
function openSession(id: string) {
  const s: Session = {
    history: new Map(),
    unsaved: new Map(),
    damaged: [],
    busy: false,
    timestamp: Date.now(),
  };
  loadHistory(id, s);
  for (const warning of s.damaged) console.warn(warning);
  sessions.set(id, s);
  return s;
}
function session(req: NextRequest) {
  const now = Date.now();
  // 오래 쓰지 않은 세션은 메모리에서만 내린다. 저장하지 못한 일정이 있으면 남겨 둔다.
  for (const [key, value] of sessions)
    if (!value.busy && !value.unsaved.size && now - value.timestamp > 86400000)
      sessions.delete(key);
  const id = req.cookies.get("tripmate")?.value || "";
  const s =
    sessions.get(id) ?? (id && hasSavedTrips(id) ? openSession(id) : undefined);
  if (s) s.timestamp = now;
  return { id, s };
}
/** 결과를 버리지 않도록 저장에 실패하면 메모리에 두고 다음 기회에 다시 저장한다. */
function save(id: string, s: Session, saved: SavedTrip) {
  s.history.set(saved.threadId, summaries(saved));
  try {
    writeTrip(id, saved);
    s.unsaved.delete(saved.threadId);
  } catch (e) {
    s.unsaved.set(saved.threadId, { saved, warning: publicError(e) });
  }
}
const findTrip = (id: string, s: Session, threadId: string) =>
  s.unsaved.get(threadId)?.saved ?? readTrip(id, threadId);
/** 저장하지 못한 일정이면 화면의 답변에 그 사실을 덧붙인다. */
function withWarning(s: Session, trip: Trip): Trip {
  const warning = s.unsaved.get(trip.threadId)?.warning;
  return warning
    ? { ...trip, finalResponse: `${trip.finalResponse}\n${warning}` }
    : trip;
}
function error(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}
/** 저장소 오류도 원인만 담은 JSON으로 답한다. */
const guarded =
  (handle: (req: NextRequest) => Promise<Response>) =>
  async (req: NextRequest) => {
    try {
      return await handle(req);
    } catch (e) {
      if (e instanceof PublicError) return error(e.message, 500);
      throw e;
    }
  };
// "null"처럼 URL이 아닌 Origin도 예외 없이 교차 출처로 거부한다.
function crossOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  return (
    !!origin &&
    (!URL.canParse(origin) || new URL(origin).host !== req.headers.get("host"))
  );
}
function visible(t: Trip): Trip {
  if (config().debug) return t;
  return {
    ...t,
    executionLogs: [],
    context: [],
    search: {
      ...t.search,
      queries: [],
      raw: [],
      hits: t.search.hits.filter((h) =>
        t.itinerary.some((d) =>
          d.visits.some((v) => v.place.id === h.place.id),
        ),
      ),
    },
  };
}
export const GET = guarded(async (req) => {
  const path = req.nextUrl.pathname.slice(5);
  let { id, s } = session(req);
  if (path === "config") {
    if (!s) {
      id = crypto.randomUUID();
      s = openSession(id);
    }
    for (const { saved } of [...s.unsaved.values()]) save(id, s, saved);
    // 사용자가 파일을 되돌렸으면 서버를 다시 켜지 않아도 목록에 돌아오게 한다.
    if (s.damaged.length) loadHistory(id, s);
    const res = NextResponse.json({
      ...config(),
      // 연결이 끊긴 화면이 서버 실행의 완료 여부를 판단하는 데 쓴다.
      busy: s.busy,
      storageWarnings: [
        ...s.damaged,
        ...new Set([...s.unsaved.values()].map((v) => v.warning)),
      ],
      history: [...s.history.values()]
        .flat()
        .reverse()
        .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt)),
    });
    res.cookies.set("tripmate", id, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
      maxAge: 365 * 24 * 60 * 60,
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
  }
  if (!config().debug && !path.startsWith("travel/"))
    return error("개발자 모드가 꺼져 있습니다.", 403);
  if (path === "knowledge") return NextResponse.json(places);
  const [area, key] = path.split("/");
  const threadId =
    area === "travel"
      ? key
      : area === "workflow"
        ? [...(s?.history.values() ?? [])]
            .flat()
            .find((run) => run.runId === key)?.threadId
        : undefined;
  const runs = s && threadId ? findTrip(id, s, threadId)?.runs : undefined;
  const t =
    area === "travel"
      ? runs?.at(-1)?.trip
      : runs?.find((run) => run.trip.runId === key)?.trip;
  return s && t
    ? new Response(safeJson(visible(withWarning(s, t))), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      })
    : error("일정이나 실행 기록을 찾지 못했습니다.", 404);
});
const searchSchema = z.object({
  query: z.string().trim().min(1).max(500),
  topK: z.number().int().min(1).max(100).optional(),
  threshold: z.number().min(-1).max(1).optional(),
  category: z.enum(categories).optional(),
  indoorOnly: z.boolean().optional(),
  rainOnly: z.boolean().optional(),
  preferFree: z.boolean().optional(),
});
/** 틀린 설정값의 변수 이름, 또는 선택한 LLM과 검색 설정에서 실제로 빠진 키만 안내한다. */
function settingsMessage({
  provider,
  embeddingProvider,
  invalidSettings,
  placeDataError,
}: ReturnType<typeof config>) {
  if (invalidSettings.length)
    return (
      "환경 변수 설정값이 올바르지 않습니다. " +
      invalidSettings
        .map((name) =>
          name === "LLM_PROVIDER"
            ? `${name}: anthropic 또는 openai`
            : name === "EMBEDDING_PROVIDER"
              ? `${name}: local 또는 openai`
              : name === "PLACE_DATA"
                ? `${name}: sample 또는 tour`
                : `${name}: true 또는 false`,
        )
        .join(", ")
    );
  if (placeDataError) return placeDataError;
  if (provider === "anthropic" && !process.env.ANTHROPIC_API_KEY?.trim())
    return "Anthropic 키(ANTHROPIC_API_KEY)를 설정하거나 Mock 모드를 명시적으로 켜세요.";
  if (provider === "anthropic" && embeddingProvider === "openai")
    return "검색에 쓸 OpenAI 키(OPENAI_API_KEY)를 설정하거나 EMBEDDING_PROVIDER=local로 바꾸거나 ENABLE_MOCK_SEARCH=true로 Mock 검색을 켜세요.";
  return "OpenAI 키(OPENAI_API_KEY)를 설정하거나 Mock 모드를 명시적으로 켜세요.";
}
export const DELETE = guarded(async (req) => {
  if (crossOrigin(req)) return error("허용되지 않은 요청입니다.", 403);
  const { id, s } = session(req);
  if (!s) return error("세션이 만료되었습니다. 페이지를 새로고침하세요.", 401);
  const [area, threadId, ...rest] = req.nextUrl.pathname.slice(5).split("/");
  if (area !== "travel" || !threadId || rest.length)
    return error("잘못된 경로입니다.", 404);
  if (s.busy) return error("진행 중인 요청을 기다려 주세요.", 409);
  // 깨져서 목록에 없는 파일도 지울 수 있도록 목록이 아닌 파일로 확인한다.
  const deleted = deleteTrip(id, threadId);
  const waiting = s.unsaved.delete(threadId);
  s.history.delete(threadId);
  return deleted || waiting
    ? NextResponse.json({ ok: true })
    : error("지울 일정을 찾지 못했습니다.", 404);
});
export const POST = guarded(async (req) => {
  const path = req.nextUrl.pathname.slice(5);
  if (crossOrigin(req)) return error("허용되지 않은 요청입니다.", 403);
  const { id, s } = session(req);
  if (!s) return error("세션이 만료되었습니다. 페이지를 새로고침하세요.", 401);
  const body = await req.json().catch(() => null);
  const cfg = config();
  if (!cfg.configured) return error(settingsMessage(cfg), 503);
  if (path === "knowledge/index" || path === "search") {
    if (!cfg.debug) return error("개발자 모드가 꺼져 있습니다.", 403);
    try {
      if (path === "knowledge/index")
        return NextResponse.json(await ensureIndex());
      const result = searchSchema.safeParse(body);
      return result.success
        ? NextResponse.json(await search(result.data))
        : error("검색어와 검색 범위를 확인하세요.");
    } catch (e) {
      return error(publicError(e), 502);
    }
  }
  let input: RequestInput;
  let before: SavedTrip | null = null;
  if (path === "travel/generate") {
    const result = preferences.safeParse(body);
    if (!result.success)
      return error("여행 조건과 날짜를 확인하세요. 여행 기간은 1~7일입니다.");
    input = { preferences: result.data };
  } else if (path === "travel/revise" || path === "chat") {
    const result = change.safeParse(body);
    if (!result.success) return error("변경 요청을 확인하세요.");
    input = result.data;
    before = findTrip(id, s, input.threadId);
    if (!before) return error("여행을 다시 생성하세요.", 404);
  } else return error("잘못된 경로입니다.", 404);
  if (s.busy) return error("진행 중인 요청을 기다려 주세요.", 409);
  // 세션마다 하나씩만 실행하므로 실행 중인 세션 수가 서버 전체의 실행 수다.
  if ([...sessions.values()].filter((v) => v.busy).length >= maxRuns)
    return error(
      "지금 다른 일정을 만드는 요청이 많습니다. 잠시 후 다시 시도하세요.",
      429,
    );
  s.busy = true;
  const threadId = "threadId" in input ? input.threadId : crypto.randomUUID();
  const runId = crypto.randomUUID();
  // 그래프가 실제로 발행하는 노드 이벤트만 한 줄씩 전송한다.
  // 브라우저가 연결을 끊으면 전송만 멈추고, 실행 결과는 세션에 저장한다.
  // 대신 제한 시간이 지나면 진행 중인 LLM 호출까지 중단한다.
  let connected = true;
  const stream = new ReadableStream({
    cancel() {
      connected = false;
    },
    async start(controller) {
      const encode = new TextEncoder();
      function send(data: unknown) {
        if (connected) controller.enqueue(encode.encode(safeJson(data) + "\n"));
      }
      function progress(log: Log) {
        const {
          nodeName,
          nodeExecutionId,
          status,
          message,
          durationMs,
          retryCount,
          startedAt,
        } = log;
        send({
          type: "log",
          log: cfg.debug
            ? log
            : {
                nodeName,
                nodeExecutionId,
                status,
                message,
                durationMs,
                retryCount,
                startedAt,
                runId,
              },
        });
      }
      const limit = new AbortController();
      const timer = setTimeout(
        () =>
          limit.abort(
            new PublicError(
              `제한 시간 ${runMinutes}분을 넘어 실행을 중단했습니다. 여행 기간이나 요청을 줄여 다시 시도하세요.`,
            ),
          ),
        runMinutes * 60_000,
      );
      try {
        const trip = await runTrip({
          input,
          sessionId: id,
          threadId,
          runId,
          emit: progress,
          signal: limit.signal,
          committed: before?.committed,
        });
        const committed = await takeCommitted(id, threadId);
        save(id, s, addRun(before, trip, committed!));
        send({ type: "result", trip: visible(withWarning(s, trip)) });
      } catch (e) {
        send({ type: "error", error: publicError(e) });
      } finally {
        clearTimeout(timer);
        // 실패한 실행이 남긴 상태도 메모리에서 지운다. 다음 요청은 파일에서 시작한다.
        await takeCommitted(id, threadId);
        s.busy = false;
        if (connected) controller.close();
        // 중단된 노드가 뒤늦게 남기는 로그를 닫힌 스트림에 쓰지 않는다.
        connected = false;
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
});
