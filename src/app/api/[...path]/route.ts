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
import { runTrip } from "@/lib/graph";
import { places, search, ensureIndex } from "@/lib/rag";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Session = {
  threads: Map<string, Trip>;
  runs: Map<string, Trip>;
  busy: boolean;
  timestamp: number;
};
const shared = globalThis as typeof globalThis & {
  tripSessions?: Map<string, Session>;
};
const sessions = (shared.tripSessions ??= new Map<string, Session>());
function session(req: NextRequest) {
  const now = Date.now();
  for (const [key, value] of sessions)
    if (!value.busy && now - value.timestamp > 86400000) sessions.delete(key);
  const id = req.cookies.get("tripmate")?.value || "";
  const s = sessions.get(id);
  if (s) s.timestamp = now;
  return { id, s };
}
function error(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}
function safe(value: unknown) {
  const keys = [process.env.OPENAI_API_KEY, process.env.ANTHROPIC_API_KEY]
    .map((key) => key?.trim())
    .filter((key): key is string => !!key);
  const json = JSON.stringify(value, (k, v) =>
    /authorization|api[_-]?key|cookie|secret/i.test(k)
      ? undefined
      : typeof v === "string"
        ? keys.reduce<string>((text, key) => text.replaceAll(key, "[숨김]"), v)
        : v,
  );
  return json.replace(/sk-[a-zA-Z0-9_-]{15,}/g, "[숨김]");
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
export async function GET(req: NextRequest) {
  const path = req.nextUrl.pathname.slice(5);
  let { id, s } = session(req);
  if (path === "config") {
    if (!s) {
      id = crypto.randomUUID();
      s = {
        threads: new Map(),
        runs: new Map(),
        timestamp: Date.now(),
        busy: false,
      };
      sessions.set(id, s);
    }
    const res = NextResponse.json({
      ...config(),
      // 연결이 끊긴 화면이 서버 실행의 완료 여부를 판단하는 데 쓴다.
      busy: s.busy,
      history: [...s.runs.values()]
        .reverse()
        .map((t) => ({
          runId: t.runId,
          threadId: t.threadId,
          title: t.userRequest || t.preferences.startDate,
        })),
    });
    res.cookies.set("tripmate", id, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
  }
  if (!config().debug && !path.startsWith("travel/"))
    return error("개발자 모드가 꺼져 있습니다.", 403);
  if (path === "knowledge") return NextResponse.json(places);
  const [area, key] = path.split("/");
  const t =
    area === "travel"
      ? s?.threads.get(key)
      : area === "workflow"
        ? s?.runs.get(key)
        : null;
  return t
    ? new Response(safe(visible(t)), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      })
    : error("일정이나 실행 기록을 찾지 못했습니다.", 404);
}
const searchSchema = z.object({
  query: z.string().trim().min(1).max(500),
  topK: z.number().int().min(1).max(100).optional(),
  threshold: z.number().min(-1).max(1).optional(),
  category: z.enum(categories).optional(),
  indoorOnly: z.boolean().optional(),
  rainOnly: z.boolean().optional(),
  preferFree: z.boolean().optional(),
});
const failed =
  "처리 중 오류가 발생했습니다. API 키와 연결 상태, 모델 설정을 확인한 후 다시 시도하세요.";
/** 선택한 LLM과 검색 설정에서 실제로 빠진 키만 안내한다. */
function missingKeyMessage({
  provider,
  mockSearch,
}: ReturnType<typeof config>) {
  if (provider === "anthropic" && !process.env.ANTHROPIC_API_KEY?.trim())
    return "Anthropic 키(ANTHROPIC_API_KEY)를 설정하거나 Mock 모드를 명시적으로 켜세요.";
  if (provider === "anthropic" && !mockSearch)
    return "검색에 쓸 OpenAI 키(OPENAI_API_KEY)를 설정하거나 ENABLE_MOCK_SEARCH=true로 Mock 검색을 켜세요.";
  return "OpenAI 키(OPENAI_API_KEY)를 설정하거나 Mock 모드를 명시적으로 켜세요.";
}
export async function POST(req: NextRequest) {
  const path = req.nextUrl.pathname.slice(5);
  const origin = req.headers.get("origin");
  // "null"처럼 URL이 아닌 Origin도 예외 없이 교차 출처로 거부한다.
  if (
    origin &&
    (!URL.canParse(origin) || new URL(origin).host !== req.headers.get("host"))
  )
    return error("허용되지 않은 요청입니다.", 403);
  const { id, s } = session(req);
  if (!s) return error("세션이 만료되었습니다. 페이지를 새로고침하세요.", 401);
  const body = await req.json().catch(() => null);
  const cfg = config();
  if (!cfg.configured)
    return error(missingKeyMessage(cfg), 503);
  if (path === "knowledge/index" || path === "search") {
    if (!cfg.debug) return error("개발자 모드가 꺼져 있습니다.", 403);
    try {
      if (path === "knowledge/index")
        return NextResponse.json(await ensureIndex());
      const result = searchSchema.safeParse(body);
      return result.success
        ? NextResponse.json(await search(result.data))
        : error("검색어와 검색 범위를 확인하세요.");
    } catch {
      return error(failed, 502);
    }
  }
  let input: RequestInput;
  if (path === "travel/generate") {
    const result = preferences.safeParse(body);
    if (!result.success)
      return error("여행 조건과 날짜를 확인하세요. 여행 기간은 1~7일입니다.");
    input = { preferences: result.data };
  } else if (path === "travel/revise" || path === "chat") {
    const result = change.safeParse(body);
    if (!result.success) return error("변경 요청을 확인하세요.");
    input = result.data;
    if (!s.threads.has(input.threadId))
      return error("여행을 다시 생성하세요.", 404);
  } else return error("잘못된 경로입니다.", 404);
  if (s.busy) return error("진행 중인 요청을 기다려 주세요.", 409);
  s.busy = true;
  const threadId = "threadId" in input ? input.threadId : crypto.randomUUID();
  const runId = crypto.randomUUID();
  // 그래프가 실제로 발행하는 노드 이벤트만 한 줄씩 전송한다.
  // 브라우저가 연결을 끊으면 전송만 멈추고, 실행 결과는 세션에 저장한다.
  let connected = true;
  const stream = new ReadableStream({
    cancel() {
      connected = false;
    },
    async start(controller) {
      const encode = new TextEncoder();
      function send(data: unknown) {
        if (connected)
          controller.enqueue(encode.encode(safe(data) + "\n"));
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
      try {
        const trip = await runTrip({
          input,
          sessionId: id,
          threadId,
          runId,
          emit: progress,
        });
        s.threads.set(threadId, trip);
        s.runs.set(runId, trip);
        if (s.runs.size > 25) s.runs.delete([...s.runs.keys()][0]);
        send({ type: "result", trip: visible(trip) });
      } catch {
        send({ type: "error", error: failed });
      } finally {
        s.busy = false;
        if (connected) controller.close();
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
}
