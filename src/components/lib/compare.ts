import type { Day, Place } from "@/types";

export type PlaceChange = {
  place: Place;
  kind: "added" | "removed" | "moved" | "retimed" | "same";
  before?: { day: number; arrival: string };
  after?: { day: number; arrival: string };
};

const index = (days: Day[]) =>
  new Map(
    days.flatMap((d) =>
      d.visits.map(
        (v) =>
          [
            v.place.id,
            { place: v.place, day: d.day, arrival: v.arrival },
          ] as const,
      ),
    ),
  );

/** 장소 ID를 기준으로 수정 전후 일정을 비교한다. */
export function compareItineraries(before: Day[], after: Day[]): PlaceChange[] {
  const a = index(before);
  const b = index(after);
  const current = [...b].map(([id, now]): PlaceChange => {
    const old = a.get(id);
    if (!old) return { place: now.place, kind: "added", after: now };
    const kind =
      old.day !== now.day
        ? "moved"
        : old.arrival !== now.arrival
          ? "retimed"
          : "same";
    return { place: now.place, kind, before: old, after: now };
  });
  const removed = [...a]
    .filter(([id]) => !b.has(id))
    .map(([, old]): PlaceChange => ({
      place: old.place,
      kind: "removed",
      before: old,
    }));
  return [...current, ...removed];
}
