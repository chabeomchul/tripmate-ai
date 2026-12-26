import type { Trip } from "@/types";
import { compareItineraries, type PlaceChange } from "@/components/lib/compare";
import { cn } from "@/components/lib/cn";
import { costKeys, costLabels, signedWon, won } from "@/components/lib/format";
import { Badge, type Tone } from "@/components/ui/badge";

const kinds: Record<PlaceChange["kind"], { label: string; tone: Tone }> = {
  added: { label: "추가", tone: "lagoon" },
  removed: { label: "삭제", tone: "danger" },
  moved: { label: "날짜 변경", tone: "sea" },
  retimed: { label: "시간 변경", tone: "tewak" },
  same: { label: "그대로", tone: "neutral" },
};
const slot = (x?: { day: number; arrival: string }) =>
  x ? `${x.day}일차 ${x.arrival}` : "없음";

export function ComparePanel({ trip }: { trip: Trip }) {
  if (!trip.previousItinerary.length)
    return (
      <p className="py-6 text-basalt">
        아직 수정한 내용이 없습니다. 채팅이나 장소의 대체·삭제 버튼으로 일정을
        바꾸면 이전 일정과 나란히 비교해 드립니다.
      </p>
    );
  const changes = compareItineraries(trip.previousItinerary, trip.itinerary);
  const changed = changes.filter((c) => c.kind !== "same").length;
  const before = trip.previousBudget;
  const after = trip.budgetSummary;
  const head = "py-2.5 pr-3 text-left text-sm font-semibold text-basalt";
  return (
    <div className="space-y-10">
      <div>
        <h3 className="text-xl font-bold">
          {changed
            ? `장소 ${changed}곳이 달라졌습니다`
            : "장소와 시간은 그대로입니다"}
        </h3>
        <table className="mt-3 w-full text-[15px]">
          <thead className="border-b">
            <tr>
              <th scope="col" className={head}>
                장소
              </th>
              <th scope="col" className={head}>
                이전
              </th>
              <th scope="col" className={head}>
                지금
              </th>
            </tr>
          </thead>
          <tbody className="divide-y border-b">
            {changes.map((c) => (
              <tr key={c.place.id} className="align-top">
                <th scope="row" className="py-3 pr-3 text-left font-semibold">
                  <span
                    className={cn(
                      "mr-2",
                      c.kind === "removed" && "text-basalt line-through",
                    )}
                  >
                    {c.place.name}
                  </span>
                  <Badge tone={kinds[c.kind].tone}>{kinds[c.kind].label}</Badge>
                </th>
                <td className="py-3 pr-3 text-basalt tabular-nums">
                  {slot(c.before)}
                </td>
                <td className="py-3 tabular-nums">{slot(c.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {before && (
        <div>
          <h3 className="text-xl font-bold">
            {before.total === after.total
              ? "총비용은 그대로입니다"
              : `총비용이 ${won(Math.abs(after.total - before.total))} ${after.total > before.total ? "늘었습니다" : "줄었습니다"}`}
          </h3>
          <table className="mt-3 w-full text-[15px] tabular-nums">
            <thead className="border-b">
              <tr>
                <th scope="col" className={head}>
                  항목
                </th>
                <th scope="col" className={cn(head, "text-right")}>
                  이전
                </th>
                <th scope="col" className={cn(head, "text-right")}>
                  지금
                </th>
                <th
                  scope="col"
                  className={cn(head, "pr-0 text-right max-sm:hidden")}
                >
                  차이
                </th>
              </tr>
            </thead>
            <tbody className="divide-y border-b">
              {costKeys.map((key) => (
                <tr key={key}>
                  <th scope="row" className="py-2.5 text-left font-normal">
                    {costLabels[key]}
                  </th>
                  <td className="pr-3 text-right text-basalt">
                    {won(before[key])}
                  </td>
                  <td className="text-right sm:pr-3">{won(after[key])}</td>
                  <td className="text-right max-sm:hidden">
                    {signedWon(after[key] - before[key])}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="font-bold">
              <tr>
                <th scope="row" className="py-3 text-left">
                  총액
                </th>
                <td className="pr-3 text-right">{won(before.total)}</td>
                <td className="text-right sm:pr-3">{won(after.total)}</td>
                <td className="text-right max-sm:hidden">
                  {signedWon(after.total - before.total)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
