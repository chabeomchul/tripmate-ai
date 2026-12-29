import { redisConnection } from "@/lib/config";
import { PublicError } from "@/lib/ai/models";

export type Command = (string | number)[];
const timeoutMs = 8000;

/** 오류 원문에는 보낸 명령(일정 내용)이 섞일 수 있으므로 원인만 추려 알린다. */
function failure(status: number, message: string) {
  if (status === 401 || status === 403 || /WRONGPASS|NOPERM/.test(message))
    return "일정 저장소 인증에 실패했습니다. Redis 토큰을 확인하세요.";
  if (status === 413 || /max request size/i.test(message))
    return "일정이 너무 커서 저장소가 받지 못했습니다.";
  if (status === 429 || /limit|quota|OOM|capacity/i.test(message))
    return "일정 저장소의 사용 한도나 용량을 넘었습니다.";
  return `일정 저장소가 요청을 처리하지 못했습니다(${status}).`;
}
/** retry는 두 번 실행해도 결과가 같은 명령에만 쓴다. */
async function send(path: string, body: unknown, retry: boolean) {
  const connection = redisConnection();
  if (!connection)
    throw new PublicError("일정 저장소의 Redis 설정이 없습니다.");
  for (let attempt = 1; ; attempt++) {
    const last = !retry || attempt === 2;
    let status: number;
    let data: unknown;
    try {
      const res = await fetch(connection.url + path, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${connection.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
      data = await res.json().catch(() => null);
    } catch {
      if (!last) continue;
      throw new PublicError("일정 저장소에 연결하지 못했습니다.");
    }
    if (status >= 500 && !last) continue;
    const items = Array.isArray(data) ? data : [data];
    const failed = items.find(
      (item) => !item || typeof item !== "object" || !("result" in item),
    );
    if (status !== 200 || !items.length || failed !== undefined)
      throw new PublicError(failure(status, String(failed?.error ?? "")));
    return items.map((item) => (item as { result: unknown }).result);
  }
}
export const command = async (body: Command, { retry = false } = {}) =>
  (await send("", body, retry))[0];
export const pipeline = (body: Command[], { retry = false } = {}) =>
  send("/pipeline", body, retry);
/** 모두 한 번에 적용한다. */
export const transaction = (body: Command[], { retry = false } = {}) =>
  send("/multi-exec", body, retry);
