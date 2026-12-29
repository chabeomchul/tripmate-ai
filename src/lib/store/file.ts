import { publicError } from "@/lib/ai/models";
import {
  deleteTrip,
  hasSavedTrips,
  readTrip,
  readTrips,
  writeTrip,
  type SavedTrip,
} from "@/lib/storage";
import {
  maxRuns,
  newestFirst,
  summaries,
  type RunSummary,
  type TripStore,
} from "./types";

/** 일정의 원본은 파일이다. 메모리에는 목록과 아직 저장하지 못한 일정만 둔다. */
type Session = {
  history: Map<string, RunSummary[]>;
  unsaved: Map<string, { saved: SavedTrip; warning: string }>;
  /** 읽지 못한 파일에 대한 안내 */
  damaged: string[];
  busy: boolean;
  timestamp: number;
};
const shared = globalThis as typeof globalThis & {
  tripSessions?: Map<string, Session>;
};
const sessions = (shared.tripSessions ??= new Map<string, Session>());

/** 파일에서 목록을 다시 읽는다. 저장하지 못한 일정은 메모리의 것이 최신이다. */
function loadHistory(id: string, s: Session) {
  const { trips, warnings } = readTrips(id);
  s.damaged = warnings;
  s.history = new Map(
    [...trips, ...[...s.unsaved.values()].map((v) => v.saved)].map((saved) => [
      saved.threadId,
      summaries(saved),
    ]),
  );
}
function openSession(id: string) {
  const s: Session = {
    history: new Map(),
    unsaved: new Map(),
    damaged: [],
    busy: false,
    timestamp: Date.now(),
  };
  loadHistory(id, s);
  for (const warning of s.damaged) console.warn(warning);
  sessions.set(id, s);
  return s;
}
/** 결과를 버리지 않도록 저장에 실패하면 메모리에 두고 다음 기회에 다시 저장한다. */
function save(id: string, s: Session, saved: SavedTrip) {
  s.history.set(saved.threadId, summaries(saved));
  try {
    writeTrip(id, saved);
    s.unsaved.delete(saved.threadId);
  } catch (e) {
    s.unsaved.set(saved.threadId, { saved, warning: publicError(e) });
  }
}
export function openFileStore(
  id: string,
  create: boolean,
): TripStore | undefined {
  const now = Date.now();
  // 오래 쓰지 않은 세션은 메모리에서만 내린다. 저장하지 못한 일정이 있으면 남겨 둔다.
  for (const [key, value] of sessions)
    if (!value.busy && !value.unsaved.size && now - value.timestamp > 86400000)
      sessions.delete(key);
  const s =
    sessions.get(id) ??
    (create || (id && hasSavedTrips(id)) ? openSession(id) : undefined);
  if (!s) return undefined;
  s.timestamp = now;
  return {
    async overview() {
      for (const { saved } of [...s.unsaved.values()]) save(id, s, saved);
      // 사용자가 파일을 되돌렸으면 서버를 다시 켜지 않아도 목록에 돌아오게 한다.
      if (s.damaged.length) loadHistory(id, s);
      return {
        busy: s.busy,
        storageWarnings: [
          ...s.damaged,
          ...new Set([...s.unsaved.values()].map((v) => v.warning)),
        ],
        history: newestFirst([...s.history.values()].flat()),
      };
    },
    find: async (threadId) =>
      s.unsaved.get(threadId)?.saved ?? readTrip(id, threadId),
    threadOf: async (runId) =>
      [...s.history.values()].flat().find((run) => run.runId === runId)
        ?.threadId,
    warning: (threadId) => s.unsaved.get(threadId)?.warning,
    save: async (saved) => save(id, s, saved),
    async remove(threadId) {
      // 깨져서 목록에 없는 파일도 지울 수 있도록 목록이 아닌 파일로 확인한다.
      const deleted = deleteTrip(id, threadId);
      const waiting = s.unsaved.delete(threadId);
      s.history.delete(threadId);
      return deleted || waiting;
    },
    async lock(kind) {
      if (s.busy) return "busy";
      // 세션마다 하나씩만 실행하므로 실행 중인 세션 수가 서버 전체의 실행 수다.
      if (
        kind === "run" &&
        [...sessions.values()].filter((v) => v.busy).length >= maxRuns
      )
        return "full";
      s.busy = true;
      return {
        release: async () => {
          s.busy = false;
        },
      };
    },
  };
}
