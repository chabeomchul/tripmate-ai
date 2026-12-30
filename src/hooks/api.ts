import type { Log, Trip } from "@/types";
import { readNdjson } from "@/components/lib/ndjson";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** 요청을 보낸 뒤 결과를 모르는 상태. 서버는 연결이 끊겨도 실행을 마치고 저장한다. */
export class DisconnectedError extends ApiError {}

/** 로그인하지 않았거나 만료되어 서버가 아무 일도 하지 않은 상태 */
export class LoginRequiredError extends ApiError {
  constructor() {
    super("로그인이 만료되었습니다. 다시 로그인한 뒤 시도하세요.", 401);
  }
}

let notifyLoginRequired = () => {};
/** 어느 화면의 요청이든 로그인이 필요하다는 답을 받으면 알려 준다. */
export const onLoginRequired = (listener: () => void) => {
  notifyLoginRequired = listener;
};
// 로그인하기 전에 보낸 요청의 늦은 401로 다시 로그인하라고 하지 않게 구분한다.
let logins = 0;

const offline =
  "서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.";

async function request(path: string, init?: RequestInit) {
  const sentAt = logins;
  const res = await fetch(`/api/${path}`, {
    credentials: "same-origin",
    ...init,
  }).catch(() => {
    throw new ApiError(offline, 0);
  });
  if (res.ok) return res;
  const body = (await res.json().catch(() => null)) as {
    error?: string;
    loginRequired?: boolean;
  } | null;
  if (res.status === 401 && body?.loginRequired) {
    if (sentAt === logins) notifyLoginRequired();
    throw new LoginRequiredError();
  }
  throw new ApiError(
    body?.error ?? `요청을 처리하지 못했습니다. (HTTP ${res.status})`,
    res.status,
  );
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const getJson = async <T>(path: string) =>
  (await (await request(path)).json()) as T;

export const postJson = async <T>(path: string, body: unknown = {}) =>
  (await (await request(path, post(body))).json()) as T;

export const deleteJson = async <T>(path: string) =>
  (await (await request(path, { method: "DELETE" })).json()) as T;

export async function postLogin(id: string, password: string) {
  const { user } = await postJson<{ user: string }>("login", { id, password });
  logins++;
  return user;
}

type StreamEvent =
  | { type: "log"; log: Log }
  | { type: "result"; trip: Trip }
  | { type: "error"; error: string };

/** 서버 앞단이 대신 답한 오류. 실행이 시작됐는지 알 수 없다. */
const isGatewayError = (status: number) => status === 502 || status === 504;

/**
 * result 이벤트를 받은 경우에만 성공이다. 서버가 실패를 알리면 ApiError,
 * 결과를 모른 채 끊기면 DisconnectedError를 던져 재전송 여부를 구분하게 한다.
 */
export async function streamTrip(
  path: string,
  body: unknown,
  onLog: (log: Log) => void,
) {
  const res = await request(path, post(body)).catch((e: unknown) => {
    if (e instanceof ApiError && (e.status === 0 || isGatewayError(e.status)))
      throw new DisconnectedError(e.message, e.status);
    throw e;
  });
  let trip: Trip | undefined;
  let failure: string | undefined;
  let broken = false;
  try {
    if (res.body)
      await readNdjson(res.body, (raw) => {
        const event = raw as StreamEvent;
        if (event.type === "log") onLog(event.log);
        else if (event.type === "result") trip = event.trip;
        else if (event.type === "error") failure = event.error;
      });
  } catch {
    broken = true;
  }
  if (trip) return trip;
  if (failure) throw new ApiError(failure, res.status);
  throw new DisconnectedError(
    broken
      ? "실시간 연결이 끊겨 결과를 받지 못했습니다."
      : "결과를 받기 전에 연결이 끝났습니다.",
    res.status,
  );
}

export const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : "알 수 없는 오류가 발생했습니다.";
