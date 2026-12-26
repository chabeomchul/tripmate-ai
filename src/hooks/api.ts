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

const offline =
  "서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.";

async function request(path: string, init?: RequestInit) {
  const res = await fetch(`/api/${path}`, {
    credentials: "same-origin",
    ...init,
  }).catch(() => {
    throw new ApiError(offline, 0);
  });
  if (res.ok) return res;
  const body = (await res.json().catch(() => null)) as {
    error?: string;
  } | null;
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

type StreamEvent =
  | { type: "log"; log: Log }
  | { type: "result"; trip: Trip }
  | { type: "error"; error: string };

/** result 이벤트를 받은 경우에만 성공이다. 그 전에 끊긴 스트림은 오류로 처리한다. */
export async function streamTrip(
  path: string,
  body: unknown,
  onLog: (log: Log) => void,
) {
  const res = await request(path, post(body));
  if (!res.body) throw new ApiError("서버 응답이 비어 있습니다.", res.status);
  let trip: Trip | undefined;
  let failure: string | undefined;
  try {
    await readNdjson(res.body, (raw) => {
      const event = raw as StreamEvent;
      if (event.type === "log") onLog(event.log);
      else if (event.type === "result") trip = event.trip;
      else if (event.type === "error") failure = event.error;
    });
  } catch {
    failure ??= "실시간 연결이 끊겨 결과를 받지 못했습니다. 다시 시도하세요.";
  }
  if (trip) return trip;
  throw new ApiError(
    failure ?? "결과를 받기 전에 연결이 끝났습니다. 다시 시도하세요.",
    res.status,
  );
}

export const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : "알 수 없는 오류가 발생했습니다.";
