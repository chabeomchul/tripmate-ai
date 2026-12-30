// 공식 자료의 문장을 보수적으로 해석한다. 확신할 수 없으면 null을 돌려주고 추정은 호출한 쪽이 한다.
const entities: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  middot: "·", lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', ndash: "~", hellip: "…",
};
const tags = /<\/?[a-z][^>]*>/gi;
/** HTML 태그, 특수 문자 표기, 보이지 않는 문자를 정리한다. */
export function clean(value: string | undefined) {
  return (value ?? "")
    .replace(/<(br|\/p|\/li|\/div)\b[^>]*>/gi, "\n")
    .replace(tags, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== "#") return entities[name.toLowerCase()] ?? whole;
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(tags, "")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .replace(/ ?\n[\s]*/g, "\n")
    .trim();
}

const names = "일월화수목금토";
const day = `[${names}]`;
const dash = "[~\\-–—∼〜～]";
/** 문장에 적힌 요일. 없으면 null. "3월", "1일", "공휴일"은 요일이 아니다. */
export function weekdays(text: string): number[] | null {
  const found = new Set<number>();
  if (/매일/.test(text)) for (let i = 0; i < 7; i++) found.add(i);
  if (/평일|주중/.test(text)) for (let i = 1; i < 6; i++) found.add(i);
  if (/주말/.test(text)) [0, 6].forEach((i) => found.add(i));
  const rest = text.replace(
    new RegExp(`(?<![가-힣\\d]|\\d\\s)(${day})(?:요일)?\\s*${dash}\\s*(${day})(?:요일)?(?![가-힣])`, "g"),
    (_, a: string, b: string) => {
      for (let i = names.indexOf(a); ; i = (i + 1) % 7) {
        found.add(i);
        if (i === names.indexOf(b)) return " ";
      }
    },
  );
  for (const [, a] of rest.matchAll(new RegExp(`(${day})요일`, "g")))
    found.add(names.indexOf(a));
  // "월·화", "토일"처럼 줄인 표기. "월 1회"의 월은 달이다.
  for (const [, list] of rest.matchAll(
    new RegExp(`(?<![가-힣\\d])(${day}{1,7})(?![가-힣]|\\s*\\d)`, "g"),
  ))
    for (const a of list) found.add(names.indexOf(a));
  return found.size ? [...found].sort() : null;
}
/**
 * 매주 쉬는 요일. "매월 둘째 화요일"처럼 일부 주만 쉬어도 그 요일은 피한다.
 * 명절이나 "1월 1일"은 요일로 바꿀 수 없어 원문에만 남긴다.
 */
export function closedDays(text: string): number[] {
  const always = text
    .replace(/\(?[월화수목금토일]요일(이|에)?\s*(공휴일|휴일|명절|연휴)[^)/\n]*\)?/g, " ")
    .replace(/(※|단,|단 |다만)[^\n]*/g, " ");
  return weekdays(always) ?? [];
}

const time =
  "(오전|오후|낮|밤|저녁|새벽|아침)?\\s*(?:(\\d{1,2})(?::(\\d{2})|시(?:\\s*(\\d{1,2})분|\\s*(반))?)|(일출|일몰)(?:\\s*(?:시간|시|전|후))?)";
type Clock = { at: number; half: string | undefined; sun: boolean };
function readTime(m: (string | undefined)[], offset: number): Clock | null {
  const [half, hour, colon, minute, thirty, sun] = m.slice(offset, offset + 6);
  // 제주에서 가장 늦은 일출과 가장 이른 일몰보다 안쪽으로 잡는다.
  if (sun) return { at: sun === "일출" ? 480 : 1020, half, sun: true };
  let h = Number(hour);
  const min = thirty ? 30 : Number(colon ?? minute ?? 0);
  if (h > 24 || min > 59 || (h === 24 && min)) return null;
  if (/오후|저녁|밤|낮/.test(half ?? "") && h < 12) h += 12;
  if (/오전|새벽/.test(half ?? "") && h === 12) h = 0;
  return { at: h * 60 + min, half, sun: false };
}
const clock = (at: number) =>
  [Math.floor(at / 60) % 24, at % 60].map((n) => String(n).padStart(2, "0")).join(":");
type Window = [number, number];
const length = ([from, to]: Window) => to - from;
const overlap = (a: Window, b: Window): Window => [Math.max(a[0], b[0]), Math.min(a[1], b[1])];
const longer = (a: Window, b: Window) => (length(b) > length(a) ? b : a);

export type Hours = {
  open: string;
  close: string;
  minutes: number;
  /** 영업 요일이 따로 적혀 있을 때 빠진 요일 */
  closed: number[];
  /** 문장을 하나의 시간으로 정하지 못해 어림한 경우 */
  estimated: boolean;
  /** 일 년 중 일부 달에만 여는 곳 */
  seasonal: boolean;
};
const restWord = "(?:정기\\s*)?(?:휴무|휴관|휴업|휴점|휴장)";
/**
 * 이용 시간 문장에서 언제 가도 열려 있는 시간대를 구한다.
 * 계절·요일별로 다르면 모두 겹치는 시간, 쉬는 시간이 있으면 더 긴 쪽만 쓴다.
 * 입장 마감이 있으면 stay분 머무는 사람이 마감 전에 도착하도록 닫는 시각을 당긴다.
 */
export function parseHours(raw: string, stay: number): Hours | null {
  let text = raw
    .replace(/：/g, ":")
    .replace(/익일|다음\s*날|당일|명일/g, "")
    .replace(/(?<![:\d])(\d{1,2})\s*~\s*(\d{1,2})시/g, "$1시~$2시");
  if (/입실|퇴실|체크\s*(인|아웃)/.test(text)) return null;
  // 바깥은 상시 개방이고 적힌 시간은 내부용이면, 그 시간만 방문할 수 있는 것으로 읽지 않는다.
  if (/외부[^\n\d가-힣]{0,6}(상시|24\s*시간)/.test(text) && /내부/.test(text)) return null;
  const closed = new Set<number>();
  text = text.replace(
    new RegExp(`(?:매주|매월|격주)?[^\\n\\[\\]():]{0,12}?${day}요일\\s*(?:은|에)?\\s*${restWord}`, "g"),
    (phrase) => {
      closedDays(phrase).forEach((d) => closed.add(d));
      return " ";
    },
  );
  const entries: number[] = [];
  const before: number[] = [];
  const entry = "(?:입장|입장권|매표|발권|접수|주문|탑승|체험|이용)";
  const take = (pattern: string, read: (m: RegExpMatchArray) => void) => {
    text = text.replace(new RegExp(pattern, "gi"), (...m) => {
      read(m as unknown as RegExpMatchArray);
      return " ";
    });
  };
  const last = `(?:${entry}\\s*마감(?:\\s*시간)?|(?:마지막|최종|라스트)\\s*(?:주문|오더|입장|매표|탑승|체험)(?:\\s*시간)?|L\\.?O\\.?|last\\s*order)`;
  const addEntry = (m: RegExpMatchArray) => {
    const value = readTime(m, 1);
    if (value) entries.push(value.at);
  };
  take(`(?:종료|마감|폐장|폐관|영업|운영|일몰|관람)?[^\\d\\n(]{0,8}(\\d{1,3})\\s*(시간|분)\\s*전(?:까지)?[^\\d\\n)]{0,6}(?:입장|매표|발권|주문|접수|마감)(?:\\s*(?:마감|가능|완료))?`, (m) =>
    before.push(Number(m[1]) * (m[2] === "시간" ? 60 : 1)),
  );
  // "17:00 입장 마감"은 뒤에 다른 시각이 이어지지 않을 때만 이 순서로 읽는다.
  take(`(?<!${dash}\\s*)(?<![\\d:])${time}(?:까지)?\\s*(?:${entry}\\s*마감|(?:마지막|최종)\\s*(?:주문|입장))(?!\\s*(?:시간)?\\s*[:\\s]*\\d)`, addEntry);
  take(`${last}\\s*[:\\-]?\\s*${time}`, addEntry);

  type Range = { window: Window; label: string; days: number[] | null; months: number[] | null };
  const groups = new Map<string, Range[]>();
  const breaks: Window[] = [];
  let estimated = false;
  let key = "";
  let mark: Pick<Range, "days" | "months"> = { days: null, months: null };
  let end = 0;
  const matches = [...text.matchAll(new RegExp(`${time}\\s*(?:부터)?\\s*${dash}\\s*${time}`, "g"))];
  for (const [index, m] of matches.entries()) {
    const label = text.slice(end, m.index);
    end = m.index + m[0].length;
    const from = readTime(m, 1);
    const to = readTime(m, 7);
    if (!from || !to) return null;
    let close = to.at;
    if (close <= from.at) {
      if (from.half && !to.half && close <= 720) close += 720;
      // 새벽 5시까지만 자정을 넘긴 영업으로 본다. 그보다 늦으면 잘못 적힌 값일 수 있다.
      else if (close <= 300 && from.at >= 600) close += 1440;
      else return null;
    }
    const window: Window = [from.at, close];
    const rest = /브레이크|휴게|휴식|준비\s*(?:시간|기간|타임)|점심\s*시간|쉬는|break/i;
    const trailing = index === matches.length - 1 && /^\s*\(?\s*(브레이크|휴게|휴식|break)/i.test(text.slice(end));
    if (rest.test(label) || (trailing && index > 0)) {
      breaks.push(window);
      continue;
    }
    if (/(매표|발권|접수|입장)\s*(시간)?\s*[:\-]?\s*$/.test(label) && matches.length > 1) {
      entries.push(close);
      continue;
    }
    if (/(공연|상영|예약|문의|전화|상담|주차|셔틀)[^\n]{0,6}$/.test(label)) continue;
    estimated ||= from.sun || to.sun;
    const days = weekdays(label);
    const months = monthsIn(label);
    const season = label.match(/하절기|동절기|여름|겨울|봄|가을|성수기|비수기|춘추/)?.[0];
    if (days || months || season || /공휴일/.test(label)) {
      mark = { days: days ?? (season || months ? null : mark.days), months };
      key = JSON.stringify([days, months, season, /공휴일/.test(label)]);
    }
    groups.set(key, [...(groups.get(key) ?? []), { window, label, ...mark }]);
  }
  const all = [...groups.values()].flat();
  if (!all.length) {
    if (/\d\s*(:|시(?!간))/.test(text) || !/상시|24\s*시간|항시|연중\s*개방/.test(text)) return null;
    return { open: "00:00", close: "23:59", minutes: 1439, closed: [...closed].sort(), estimated: false, seasonal: false };
  }
  const windows = [...groups.values()].map((group) => {
    // 같은 날의 떨어진 시간대는 점심·저녁 영업처럼 나뉜 것이므로 긴 쪽만 쓴다.
    const joined = group
      .map((r) => r.window)
      .reduce((a, b) => (length(overlap(a, b)) > 0 ? overlap(a, b) : longer(a, b)));
    return breaks.reduce<Window>(
      (w, b) =>
        length(overlap(w, b)) > 0
          ? longer([w[0], Math.max(w[0], b[0])], [Math.min(w[1], b[1]), w[1]])
          : w,
      joined,
    );
  });
  let result = windows.reduce(overlap);
  if (length(result) < 30) {
    result = windows.reduce(longer);
    estimated = true;
  }
  let [open, close] = result;
  for (const at of entries) if (at > open) close = Math.min(close, at + stay);
  for (const gap of before) close = Math.min(close, result[1] - gap + stay);
  if (close - open < 30) return null;
  if (all.every((r) => r.days)) {
    const works = new Set(all.flatMap((r) => r.days!));
    for (let i = 0; i < 7; i++) if (!works.has(i)) closed.add(i);
  }
  const minutes = close - open;
  // 하루 종일은 00:00~23:59로 적는다. 자정에 닫으면 00:00이고 엔진이 다음 날로 읽는다.
  if (open === 0 && close >= 1440) close = 1439;
  open = Math.min(open, 1439);
  return {
    open: clock(open),
    close: clock(close),
    minutes,
    closed: [...closed].sort(),
    estimated,
    seasonal: all.every((r) => r.months) && new Set(all.flatMap((r) => r.months!)).size < 12,
  };
}
/** "3~10월", "11월~2월", "7, 8월"에 적힌 달 */
export function monthsIn(text: string): number[] | null {
  const found = new Set<number>();
  const rest = text.replace(
    new RegExp(`(\\d{1,2})\\s*월?\\s*${dash}\\s*(?:익년\\s*)?(\\d{1,2})\\s*월`, "g"),
    (whole, a: string, b: string) => {
      const [from, to] = [Number(a), Number(b)];
      if (from < 1 || from > 12 || to < 1 || to > 12) return whole;
      for (let i = from; ; i = (i % 12) + 1) {
        found.add(i);
        if (i === to) return " ";
      }
    },
  );
  for (const [, n] of rest.matchAll(/(\d{1,2})\s*월(?!\s*\d)/g))
    if (Number(n) >= 1 && Number(n) <= 12) found.add(Number(n));
  return found.size ? [...found].sort((a, b) => a - b) : null;
}

export type Price = { adult: number; child: number; estimated: boolean };
/** 1인 요금. 성인·어린이가 모두 분명할 때만 추정이 아니다. */
export function parsePrice(raw: string): Price | null {
  const text = raw
    .replace(/(\d)\s*만\s*(\d)\s*천\s*원/g, "$1$2000원")
    .replace(/(\d)\s*만\s*원/g, "$10000원")
    .replace(/(\d)\s*천\s*원/g, "$1000원")
    // 1년권 같은 기간권이 적힌 묶음([...])은 입장료가 아니다.
    .split(/(?=[[<【])/)
    .filter((part) => !/\(\s*\d+\s*년\s*\)|\d+\s*년\s*권|연간\s*(회원|이용)권/.test(part))
    .join("");
  // 첫 줄이 "무료"나 "쇠소깍: 무료"면 입장은 무료이고, 뒤의 요금은 배·체험 같은 선택 비용이다.
  const freeEntry = /^\s*(-\s*)?((?!어린이|소인|아동|유아|청소년|경로|도민|장애|성인|어른|주차)[^:\n\d]{1,12}:\s*)?무료\s*(\n|$)/;
  if (freeEntry.test(text)) return { adult: 0, child: 0, estimated: false };
  const other = /단체|도민|할인|통합|패키지|연간|회원|야간|경로|노인|유공자|장애인|군인|주차|보증금|대관|\d{2}\s*세\s*이상|\d{2}인\s*이상/;
  const adultWord = /성인|어른|대인|일반|개인/;
  const childWord = /어린이|소인|아동|초등/;
  const teenWord = /청소년|중고생|학생/;
  const adults: number[] = [], children: number[] = [], teens: number[] = [], plain: number[] = [];
  let section = "";
  let end = 0;
  for (const m of text.matchAll(/(\d{1,3}(?:,\d{3})+|\d{3,7})\s*원/g)) {
    const label = text.slice(end, m.index);
    end = m.index + m[0].length;
    const header = [...label.matchAll(/[[<【]([^\]>】]*)[\]>】]/g)].at(-1)?.[1];
    if (header !== undefined) section = header;
    const words = label.slice(label.lastIndexOf("]") + 1);
    const value = Number(m[1].replaceAll(",", ""));
    // 대당·팀당 요금은 1인 요금으로 바꿀 수 없다.
    if (/\d\s*(대|팀|척|동|객실)(당|\s|$)/.test(words) || value > 500000) return null;
    const named = adultWord.test(words) || childWord.test(words) || teenWord.test(words);
    // 여러 명 묶음 요금은 1인 요금이 아니다.
    if (/가족|(?<!\d)[2-9]\s*인/.test(words)) continue;
    // "어린이/경로/군인"처럼 어린이와 함께 적은 우대 대상은 어린이 요금을 버릴 이유가 아니다.
    const own = childWord.test(words) ? words.replace(/군인|경로|노인|유공자|장애인/g, "") : words;
    if (other.test(section) || (other.test(own) && !adultWord.test(words)) || /도민|단체|할인/.test(words)) continue;
    if (adultWord.test(words)) adults.push(value);
    if (childWord.test(words)) children.push(value);
    if (teenWord.test(words)) teens.push(value);
    if (!named) plain.push(value);
  }
  if (!end) {
    // "무료 (체험비 별도)"처럼 금액 없이 일부만 무료인 문장은 무료로 단정하지 않는다.
    return /무료/.test(text) && !/유료|별도|일부|이하|이상|미만|경우/.test(text.split("※")[0])
      ? { adult: 0, child: 0, estimated: false }
      : null;
  }
  const adult = adults[0] ?? (new Set(plain).size === 1 && !children.length ? plain[0] : undefined);
  if (adult === undefined) return null;
  const free = /(어린이|소인|아동)\s*[:：-]?\s*무료/.test(text);
  const child = children[0] ?? (free ? 0 : (teens[0] ?? adult));
  return {
    adult,
    child,
    estimated:
      !adults.length || (!children.length && !free) ||
      new Set(adults).size > 1 || new Set(children).size > 1,
  };
}
/** "약 1시간 30분". 범위로 적혀 있으면 긴 쪽을 쓴다. */
export function parseMinutes(text: string): number | null {
  const found = [...text.matchAll(/(?:(\d{1,2}(?:\.5)?)\s*시간)?\s*(?:(\d{1,3})\s*분)?/g)]
    .map(([, h, m]) => Number(h ?? 0) * 60 + Number(m ?? 0))
    .filter((n) => n >= 15 && n <= 480);
  return found.length ? Math.max(...found) : null;
}
