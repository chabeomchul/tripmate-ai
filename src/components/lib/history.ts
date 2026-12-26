export type HistoryItem = {
  runId: string;
  threadId: string;
  title: string;
  /** 저장 시각(ISO). 이전 서버 응답에는 없다. */
  savedAt?: string;
  /** 오래된 실행이라 서버가 로그를 지웠으면 false. 이전 서버 응답에는 없다. */
  hasLogs?: boolean;
};

/**
 * 고른 지난 실행의 로그가 지워졌는지. 실행이 끝나야 저장되므로 빈 로그는 대기가 아니라 정리된 것이다.
 * 목록을 받은 뒤 서버가 지웠을 수 있어, 불러온 로그가 있으면 목록보다 그 로그를 믿는다.
 */
export const logsRemoved = (
  item: Pick<HistoryItem, "hasLogs">,
  loaded?: unknown[],
) => (loaded ? !loaded.length : item.hasLogs === false);

export type SavedTrip = {
  threadId: string;
  title: string;
  savedAt?: string;
  /** 처음 만든 뒤 남아 있는 수정 기록의 수 */
  edits: number;
};

/**
 * 열기와 삭제가 여행(thread) 단위이므로 수정 기록도 한 줄로 묶는다.
 * 서버는 최신 기록부터 보내므로 시각은 첫 기록, 제목은 처음 만들 때의 요청을 쓴다.
 */
export function groupHistory(history: HistoryItem[]): SavedTrip[] {
  const trips = new Map<string, SavedTrip>();
  for (const { threadId, title, savedAt } of history) {
    const trip = trips.get(threadId);
    if (!trip) trips.set(threadId, { threadId, title, savedAt, edits: 0 });
    else {
      trip.edits++;
      trip.title = title || trip.title;
    }
  }
  return [...trips.values()];
}

/** 저장 시각을 보는 사람의 시간대로 적는다. 올해가 아니면 연도를 붙인다. */
export function savedLabel(iso?: string, now = new Date()) {
  const date = new Date(iso ?? "");
  if (Number.isNaN(date.getTime())) return "";
  const text = new Intl.DateTimeFormat("ko-KR", {
    ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }),
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  return `${text} 저장`;
}
