import { after, NextRequest, NextResponse } from "next/server";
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
import {
  brokenMessage,
  checkPassword,
  isLoginSpace,
  issueLogin,
  loginCookie,
  loginSeconds,
  loginSettings,
  loginSpace,
  loginUser,
  requiredMessage,
} from "@/lib/login";
import { limited } from "@/lib/login-limit";
import { PublicError, publicError } from "@/lib/ai/models";
import { runTrip, takeCommitted } from "@/lib/graph";
import { places, search, ensureIndex } from "@/lib/rag";
import { addRun, safeJson, type SavedTrip } from "@/lib/storage";
import { openStore, type TripStore } from "@/lib/store";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
/**
 * 실행 제한(초). maxDuration에 이르면 서버가 강제로 멈춰 결과도 오류도 남지 않으므로,
 * 저장과 응답을 마칠 30초를 남기고 먼저 끝낸다.
 */
const runSeconds = 270;
/**
 * 로그인했으면 ID로 정한 공간을 쓰고 tripmate 쿠키는 보지 않는다.
 * 로그인이 꺼져 있으면 쿠키를 쓰되, 로그인한 사람의 공간을 적어 넣은 쿠키는 받지 않는다.
 */
function sessionId(req: NextRequest, user: string | null) {
  if (user) return loginSpace(user);
  const id = req.cookies.get("tripmate")?.value || "";
  return isLoginSpace(id) ? "" : id;
}
/**
 * 브라우저가 연결을 끊어 응답이 끝나도 Vercel이 실행과 저장을 마칠 때까지 함수를 유지하게 한다.
 * 라우트를 직접 부르는 테스트에는 Next의 요청 범위가 없고, 유지할 함수도 없다.
 */
function keepAlive(work: Promise<void>) {
  try {
    after(() => work);
  } catch (e) {
    if (!/outside a request scope/.test((e as Error).message)) throw e;
  }
}
/** 저장하지 못한 일정이면 화면의 답변에 그 사실을 덧붙인다. */
function withWarning(store: TripStore, trip: Trip): Trip {
  const warning = store.warning(trip.threadId);
  return warning
    ? { ...trip, finalResponse: `${trip.finalResponse}\n${warning}` }
    : trip;
}
function error(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}
/**
 * proxy를 지나온 요청도 로그인을 다시 확인한다. user는 로그인한 ID이고, 로그인이 꺼져 있으면 null이다.
 * 저장소 오류도 원인만 담은 JSON으로 답한다.
 */
const guarded =
  (handle: (req: NextRequest, user: string | null) => Promise<Response>) =>
  async (req: NextRequest) => {
    try {
      const settings = loginSettings();
      if (settings.state === "off") return await handle(req, null);
      if (settings.state === "broken") return error(brokenMessage, 503);
      const path = req.nextUrl.pathname.slice(5);
      if (req.method === "POST" && path === "login")
        return await login(req, settings);
      const user = loginUser(settings, req);
      if (!user)
        return NextResponse.json(
          { error: requiredMessage, loginRequired: true },
          { status: 401 },
        );
      return req.method === "POST" && path === "logout"
        ? logout(req)
        : await handle(req, user);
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
const loginSchema = z.object({
  id: z.string().min(1).max(64),
  password: z.string().min(1).max(200),
});
async function login(
  req: NextRequest,
  settings: Extract<ReturnType<typeof loginSettings>, { state: "on" }>,
) {
  if (crossOrigin(req)) return error("허용되지 않은 요청입니다.", 403);
  const body = loginSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return error("ID와 비밀번호를 확인하세요.");
  const { id, password } = body.data;
  const result = await limited(req.headers, id, () =>
    checkPassword(settings.users, id, password),
  );
  if ("retryAfter" in result) {
    const res = error(
      `로그인을 여러 번 틀렸습니다. ${Math.ceil(result.retryAfter / 60)}분 뒤 다시 시도하세요.`,
      429,
    );
    res.headers.set("Retry-After", String(result.retryAfter));
    return res;
  }
  if (!result.ok) return error("ID 또는 비밀번호가 올바르지 않습니다.", 401);
  const res = NextResponse.json({ ok: true, user: id });
  res.cookies.set(loginCookie, issueLogin(settings, id), {
    ...cookieOptions(req),
    maxAge: loginSeconds,
  });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
function logout(req: NextRequest) {
  if (crossOrigin(req)) return error("허용되지 않은 요청입니다.", 403);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(loginCookie, "", { ...cookieOptions(req), maxAge: 0 });
  return res;
}
/** 배포에서는 앞단의 서버가 HTTPS를 처리하고 원래 방식을 헤더로 알려 준다. */
const cookieOptions = (req: NextRequest) => ({
  httpOnly: true,
  sameSite: "strict" as const,
  path: "/",
  secure:
    req.nextUrl.protocol === "https:" ||
    !!req.headers.get("x-forwarded-proto")?.startsWith("https"),
});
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
export const GET = guarded(async (req, user) => {
  const path = req.nextUrl.pathname.slice(5);
  let id = sessionId(req, user);
  let store = openStore(id);
  if (path === "config") {
    if (!store) {
      id = crypto.randomUUID();
      store = openStore(id, true)!;
    }
    // busy는 연결이 끊긴 화면이 서버 실행의 완료 여부를 판단하는 데 쓴다.
    const res = NextResponse.json({
      ...config(),
      ...(await store.overview()),
      user,
    });
    if (!user)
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
        ? await store?.threadOf(key)
        : undefined;
  const runs = threadId ? (await store?.find(threadId))?.runs : undefined;
  const t =
    area === "travel"
      ? runs?.at(-1)?.trip
      : runs?.find((run) => run.trip.runId === key)?.trip;
  return store && t
    ? new Response(safeJson(visible(withWarning(store, t))), {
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
  storage,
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
  if (storage === "missing")
    return "일정을 저장할 Redis가 연결되지 않았습니다. KV_REST_API_URL과 KV_REST_API_TOKEN을 모두 설정한 뒤 다시 배포하거나 서버를 다시 시작하세요.";
  if (provider === "anthropic" && !process.env.ANTHROPIC_API_KEY?.trim())
    return "Anthropic 키(ANTHROPIC_API_KEY)를 설정하거나 Mock 모드를 명시적으로 켜세요.";
  if (provider === "anthropic" && embeddingProvider === "openai")
    return "검색에 쓸 OpenAI 키(OPENAI_API_KEY)를 설정하거나 EMBEDDING_PROVIDER=local로 바꾸거나 ENABLE_MOCK_SEARCH=true로 Mock 검색을 켜세요.";
  return "OpenAI 키(OPENAI_API_KEY)를 설정하거나 Mock 모드를 명시적으로 켜세요.";
}
const lockMessages = {
  busy: "진행 중인 요청을 기다려 주세요.",
  full: "지금 다른 일정을 만드는 요청이 많습니다. 잠시 후 다시 시도하세요.",
};
export const DELETE = guarded(async (req, user) => {
  if (crossOrigin(req)) return error("허용되지 않은 요청입니다.", 403);
  const id = sessionId(req, user);
  const store = openStore(id);
  if (!store)
    return error("세션이 만료되었습니다. 페이지를 새로고침하세요.", 401);
  const [area, threadId, ...rest] = req.nextUrl.pathname.slice(5).split("/");
  if (area !== "travel" || !threadId || rest.length)
    return error("잘못된 경로입니다.", 404);
  const lock = await store.lock("edit");
  if (typeof lock === "string") return error(lockMessages[lock], 409);
  try {
    return (await store.remove(threadId))
      ? NextResponse.json({ ok: true })
      : error("지울 일정을 찾지 못했습니다.", 404);
  } finally {
    await lock.release();
  }
});
export const POST = guarded(async (req, user) => {
  const started = Date.now();
  const path = req.nextUrl.pathname.slice(5);
  if (crossOrigin(req)) return error("허용되지 않은 요청입니다.", 403);
  const id = sessionId(req, user);
  const store = openStore(id);
  if (!store)
    return error("세션이 만료되었습니다. 페이지를 새로고침하세요.", 401);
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
  if (path === "travel/generate") {
    const result = preferences.safeParse(body);
    if (!result.success)
      return error("여행 조건과 날짜를 확인하세요. 여행 기간은 1~7일입니다.");
    input = { preferences: result.data };
  } else if (path === "travel/revise" || path === "chat") {
    const result = change.safeParse(body);
    if (!result.success) return error("변경 요청을 확인하세요.");
    input = result.data;
  } else return error("잘못된 경로입니다.", 404);
  const lock = await store.lock("run");
  if (typeof lock === "string")
    return error(lockMessages[lock], lock === "busy" ? 409 : 429);
  // 다른 서버가 방금 저장한 변경을 잃지 않도록, 바꿀 일정은 잠근 뒤에 읽는다.
  let before: SavedTrip | null = null;
  if ("threadId" in input)
    try {
      before = await store.find(input.threadId);
    } finally {
      if (!before) await lock.release();
    }
  if ("threadId" in input && !before)
    return error("여행을 다시 생성하세요.", 404);
  const threadId = "threadId" in input ? input.threadId : crypto.randomUUID();
  const runId = crypto.randomUUID();
  // 그래프가 실제로 발행하는 노드 이벤트만 한 줄씩 전송한다.
  // 브라우저가 연결을 끊으면 전송만 멈추고, 실행 결과는 세션에 저장한다.
  // 대신 제한 시간이 지나면 진행 중인 LLM 호출까지 중단한다.
  let connected = true;
  let work = Promise.resolve();
  const run = async (controller: ReadableStreamDefaultController) => {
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
            `제한 시간 4분 30초를 넘어 실행을 중단했습니다. 여행 기간이나 요청을 줄여 다시 시도하세요.`,
          ),
        ),
      Math.max(0, started + runSeconds * 1000 - Date.now()),
    );
    let last: unknown;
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
      await store.save(addRun(before, trip, committed!));
      last = { type: "result", trip: visible(withWarning(store, trip)) };
    } catch (e) {
      last = { type: "error", error: publicError(e) };
    } finally {
      clearTimeout(timer);
      // 실패한 실행이 남긴 상태도 메모리에서 지운다. 다음 요청은 저장된 일정에서 시작한다.
      await takeCommitted(id, threadId);
      // 결과를 받은 화면이 바로 다음 요청을 보내도 거절되지 않도록 잠금을 먼저 푼다.
      await lock.release();
      send(last);
      if (connected) controller.close();
      // 중단된 노드가 뒤늦게 남기는 로그를 닫힌 스트림에 쓰지 않는다.
      connected = false;
    }
  };
  const stream = new ReadableStream({
    cancel() {
      connected = false;
    },
    start(controller) {
      work = run(controller);
      return work;
    },
  });
  keepAlive(work);
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
});
