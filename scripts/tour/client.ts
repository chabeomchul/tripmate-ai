// 한국관광공사 TourAPI(국문 관광정보, KorService2) 호출. 인증키는 이 파일 밖으로 나가지 않는다.
const base = "https://apis.data.go.kr/B551011/KorService2/";
export const operations = [
  "areaBasedList2",
  "detailCommon2",
  "detailIntro2",
  "detailInfo2",
] as const;
export type Operation = (typeof operations)[number];
export type Item = Record<string, string>;
export type Page = { items: Item[]; totalCount: number };
/** fatal: 키·권한·요청 형식 문제, daily: 하루 한도, failed: 이 호출만 실패 */
export class TourError extends Error {
  constructor(
    readonly kind: "fatal" | "daily" | "failed",
    message: string,
  ) {
    super(message);
  }
}
/** 다시 시도하면 풀릴 수 있는 실패 */
class RetryError extends Error {}

/**
 * 공공데이터포털은 같은 키를 Encoding(%2B 등)과 Decoding(+ 등) 두 형태로 준다.
 * 어느 쪽을 넣어도 주소에는 정확히 한 번만 인코딩한 값이 들어가게 Decoding 형태로 맞춘다.
 */
export function decodeKey(value: string | undefined) {
  const key = value?.trim() ?? "";
  if (!/%[0-9a-f]{2}/i.test(key)) return key;
  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}
/** 키가 어떤 형태로 섞여 있어도 가린다. */
export function redact(text: string, key: string) {
  if (!key) return text;
  return [encodeURIComponent(encodeURIComponent(key)), encodeURIComponent(key), key]
    .reduce((t, secret) => t.replaceAll(secret, "[숨김]"), text);
}

const reasons: Record<number, string> = {
  10: "요청 값이 잘못되었습니다.",
  11: "필수 요청 값이 없습니다.",
  12: "없거나 폐기된 서비스입니다.",
  20: "활용신청이나 접근 권한이 없습니다.",
  21: "인증키 사용이 잠시 중지되었습니다.",
  29: "차단된 IP입니다.",
  30: "등록되지 않은 인증키입니다. 신청 직후라면 잠시 뒤 다시 실행하세요.",
  31: "인증키 사용 기한이 지났습니다.",
  32: "등록되지 않은 IP입니다.",
  33: "서명되지 않은 호출입니다.",
};
function checkCode(raw: unknown) {
  const code = Number(raw);
  // 0은 정상, 3은 해당 자료 없음
  if (raw !== undefined && raw !== "" && (code === 0 || code === 3)) return;
  if (code === 22)
    throw new TourError("daily", "하루 호출 한도를 넘었습니다. (코드 22)");
  if (reasons[code])
    throw new TourError("fatal", `${reasons[code]} (코드 ${code})`);
  throw new RetryError(
    Number.isFinite(code) ? `서비스 오류 (코드 ${code})` : "알 수 없는 응답 형식",
  );
}
/** 정상 응답은 JSON이지만 키·한도 오류는 _type=json이어도 XML로 온다. */
export function parseBody(status: number, text: string): Page {
  const xmlCode = text.match(/<returnReasonCode>\s*(\d+)/)?.[1];
  if (xmlCode) checkCode(xmlCode);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const portal = body?.OpenAPI_ServiceResponse?.cmmMsgHeader?.returnReasonCode;
  if (portal !== undefined) checkCode(portal);
  const response = body?.response;
  const code = response?.header?.resultCode ?? body?.resultCode;
  if (code !== undefined) checkCode(code);
  if (status === 401 || status === 403)
    throw new TourError("fatal", `인증키나 접근 권한을 확인하세요. (HTTP ${status})`);
  if (status !== 200 || !response?.body)
    throw new RetryError(
      status === 200 ? "알 수 없는 응답 형식" : `HTTP ${status}`,
    );
  // 결과가 없으면 items가 빈 문자열이고, 한 건이면 배열이 아닐 수 있다.
  const item = response.body.items?.item ?? [];
  return {
    items: (Array.isArray(item) ? item : [item]).map((entry) =>
      Object.fromEntries(
        Object.entries(entry as object).map(([k, v]) => [k, String(v ?? "")]),
      ),
    ),
    totalCount: Number(response.body.totalCount) || 0,
  };
}

export type Client = {
  call: (op: Operation, params: Record<string, string>) => Promise<Page>;
};
export type ClientOptions = {
  key: string;
  /** 실제로 요청을 보내기 직전에 부른다. 한도를 넘으면 TourError("daily")를 던진다. */
  spend: (op: Operation) => void | Promise<void>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  /** 호출 사이 간격(ms) */
  gap?: number;
  /** 재시도 전에 기다리는 시간(ms) */
  waits?: number[];
};
export function createClient(options: ClientOptions): Client {
  const key = decodeKey(options.key);
  if (!key) throw new TourError("fatal", "TOUR_API_KEY가 없습니다.");
  const {
    spend,
    fetch: send = fetch,
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    gap = 150,
    waits = [1000, 4000, 10000],
  } = options;
  async function once(op: Operation, params: Record<string, string>) {
    const query = new URLSearchParams({
      MobileOS: "ETC",
      MobileApp: "TripMateAI",
      _type: "json",
      ...params,
    });
    let status: number, text: string;
    try {
      const response = await send(
        `${base}${op}?serviceKey=${encodeURIComponent(key)}&${query}`,
        { redirect: "error", signal: AbortSignal.timeout(20000) },
      );
      status = response.status;
      text = await response.text();
    } catch {
      // 원래 오류에는 키가 든 주소가 있을 수 있어 옮기지 않는다.
      throw new RetryError("연결 실패 또는 시간 초과");
    }
    return parseBody(status, redact(text, key));
  }
  return {
    async call(op, params) {
      for (let attempt = 0; ; attempt++) {
        await spend(op);
        await sleep(gap);
        try {
          return await once(op, params);
        } catch (error) {
          if (!(error instanceof RetryError)) throw error;
          if (attempt >= waits.length)
            throw new TourError("failed", error.message);
          await sleep(waits[attempt]);
        }
      }
    },
  };
}
