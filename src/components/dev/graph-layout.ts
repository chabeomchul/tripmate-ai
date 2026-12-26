import type { Log } from "@/types";

type Side = "t" | "r" | "b" | "l";
type Point = { x: number; y: number };
export type GraphEdge = {
  source: string;
  target: string;
  from: Side;
  to: Side;
  taken: number;
  reason?: string;
};

// 넓은 화면은 윗줄에서 아랫줄로 접히고, 수정 노드가 검증과 재검색 사이를 잇는다.
export const wide: Record<string, Point> = {
  parseRequest: { x: 0, y: 0 },
  retrievePlaces: { x: 260, y: 0 },
  rankPlaces: { x: 520, y: 0 },
  generateItinerary: { x: 780, y: 0 },
  reviseItinerary: { x: 260, y: 150 },
  buildSchedule: { x: 780, y: 300 },
  calculateBudget: { x: 520, y: 300 },
  validateItinerary: { x: 260, y: 300 },
  finalizeItinerary: { x: 0, y: 300 },
  requestUserAdjustment: { x: 260, y: 450 },
};
export const narrow: Record<string, Point> = {
  parseRequest: { x: 0, y: 0 },
  retrievePlaces: { x: 0, y: 120 },
  rankPlaces: { x: 0, y: 240 },
  generateItinerary: { x: 0, y: 360 },
  buildSchedule: { x: 0, y: 480 },
  calculateBudget: { x: 0, y: 600 },
  validateItinerary: { x: 0, y: 720 },
  finalizeItinerary: { x: 0, y: 860 },
  reviseItinerary: { x: 230, y: 420 },
  requestUserAdjustment: { x: 230, y: 860 },
};

// 기본 흐름. 최소 비용이 예산을 넘으면 해석 직후 조정 요청으로 가고, 검증 결과에 따라 완성, 수정, 사용자 조정 요청 중 하나로 갈라진다.
const flow: [string, string][] = [
  ["parseRequest", "retrievePlaces"],
  ["parseRequest", "requestUserAdjustment"],
  ["retrievePlaces", "rankPlaces"],
  ["rankPlaces", "generateItinerary"],
  ["generateItinerary", "buildSchedule"],
  ["buildSchedule", "calculateBudget"],
  ["calculateBudget", "validateItinerary"],
  ["validateItinerary", "finalizeItinerary"],
  ["validateItinerary", "reviseItinerary"],
  ["validateItinerary", "requestUserAdjustment"],
  ["reviseItinerary", "retrievePlaces"],
];

/** 두 노드의 상대 위치로 선이 나가고 들어올 면을 고른다. */
function sides(a: Point, b: Point): [Side, Side] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dy === 0) return dx > 0 ? ["r", "l"] : ["l", "r"];
  if (dx === 0) return dy > 0 ? ["b", "t"] : ["t", "b"];
  // 옆 열로 갈 때는 옆면으로 나가야 같은 열의 다른 노드 뒤를 지나지 않는다.
  if (dx > 0) return ["r", dy > 0 ? "t" : "b"];
  return [dy > 0 ? "b" : "t", "r"];
}

/** 해석에서 조정 요청으로 바로 가는 선은 사이의 노드를 피해 그래프 바깥쪽으로 돌린다. */
function detour(
  source: string,
  target: string,
  positions: Record<string, Point>,
): [Side, Side] | null {
  if (source !== "parseRequest" || target !== "requestUserAdjustment")
    return null;
  return positions === narrow ? ["r", "r"] : ["l", "l"];
}

/** 기본 흐름에 실제 로그의 이동 기록을 겹친다. 예상에 없던 이동도 기록대로 추가한다. */
export function buildEdges(
  logs: Log[],
  positions: Record<string, Point>,
): GraphEdge[] {
  const taken = new Map<string, { count: number; reason?: string }>();
  for (const log of logs) {
    if (!log.nextNode || !positions[log.nextNode] || !positions[log.nodeName])
      continue;
    const key = `${log.nodeName}>${log.nextNode}`;
    taken.set(key, {
      count: (taken.get(key)?.count ?? 0) + 1,
      reason: log.branchReason,
    });
  }
  const known = new Set(flow.map((e) => e.join(">")));
  const extra = [...taken.keys()]
    .filter((key) => !known.has(key))
    .map((key) => key.split(">") as [string, string]);
  return [...flow, ...extra].map(([source, target]) => {
    const [from, to] =
      detour(source, target, positions) ??
      sides(positions[source], positions[target]);
    const record = taken.get(`${source}>${target}`);
    return {
      source,
      target,
      from,
      to,
      taken: record?.count ?? 0,
      reason: record?.reason,
    };
  });
}
