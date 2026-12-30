import { storageKind } from "@/lib/config";
import { isLoginSpace } from "@/lib/login";
import { openFileStore } from "./file";
import { openRedisStore } from "./redis";
import type { TripStore } from "./types";

export type { RunSummary, TripStore } from "./types";

/** 저장할 곳이 없는 Vercel. 설정을 안내하는 화면만 뜨고, 생성 요청은 configured=false로 거절된다. */
const emptyStore: TripStore = {
  overview: async () => ({ busy: false, storageWarnings: [], history: [] }),
  find: async () => null,
  threadOf: async () => undefined,
  warning: () => undefined,
  save: async () => {},
  remove: async () => false,
  lock: async () => ({ release: async () => {} }),
};
/**
 * 쿠키가 없거나 모르는 세션이면 undefined. create는 방금 만든 세션 ID에만 쓴다.
 * 로그인한 사람의 공간은 아직 일정이 없어도 연다.
 */
export function openStore(id: string, create = false): TripStore | undefined {
  const kind = storageKind();
  if (kind === "redis") return openRedisStore(id, create);
  if (kind === "file") return openFileStore(id, create || isLoginSpace(id));
  return id ? emptyStore : undefined;
}
