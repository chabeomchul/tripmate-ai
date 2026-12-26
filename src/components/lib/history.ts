export type HistoryItem = {
  runId: string;
  threadId: string;
  title: string;
  /** 저장 시각(ISO). 이전 서버 응답에는 없다. */
  savedAt?: string;
};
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
