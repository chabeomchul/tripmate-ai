import type { SavedTrip } from "@/lib/storage";

export type RunSummary = {
  runId: string;
  threadId: string;
  title: string;
  savedAt: string;
  /** 오래된 실행은 로그를 지우고 일정만 남긴다. */
  hasLogs: boolean;
};
/** 한 세션(쿠키)의 저장소. 파일과 Redis가 같은 모양을 쓴다. */
export type TripStore = {
  /** 저장하지 못한 일정을 다시 저장해 보고 목록, 실행 여부, 저장 문제를 돌려준다. */
  overview(): Promise<{
    busy: boolean;
    storageWarnings: string[];
    /** 최근 실행이 먼저 */
    history: RunSummary[];
  }>;
  /** 없으면 null, 깨졌거나 읽지 못하면 PublicError를 던진다. */
  find(threadId: string): Promise<SavedTrip | null>;
  threadOf(runId: string): Promise<string | undefined>;
  /** 저장하지 못한 일정이면 그 안내 */
  warning(threadId: string): string | undefined;
  /** 실패해도 던지지 않고 결과를 메모리에 두며 warning으로 알린다. lock을 잡고 부른다. */
  save(saved: SavedTrip): Promise<void>;
  /** 지울 일정이 없으면 false. lock을 잡고 부른다. */
  remove(threadId: string): Promise<boolean>;
  /**
   * 세션마다 하나씩만 바꾸게 한다. run은 전체 실행 수도 센다.
   * busy: 이 세션이 진행 중, full: 전체 실행이 가득 참
   */
  lock(kind: "run" | "edit"): Promise<Lock | "busy" | "full">;
};
export type Lock = { release(): Promise<void> };
export const maxRuns = 3;

export const summaries = ({ threadId, runs }: SavedTrip): RunSummary[] =>
  runs.map(({ savedAt, trip }) => ({
    runId: trip.runId,
    threadId,
    title: trip.userRequest || trip.preferences.startDate,
    savedAt,
    hasLogs: trip.executionLogs.length > 0,
  }));
export const newestFirst = (runs: RunSummary[]) =>
  runs.reverse().sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
