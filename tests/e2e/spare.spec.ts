// 장소 사이 30분 이상 빈 시간이 일정표와 Markdown에 보이는지 확인한다.
import { readFile } from "node:fs/promises";
import type { Day, Preferences } from "../../src/types";
import { expect, generate, noHorizontalScroll, test } from "./common";

const minutes = (time: string) =>
  Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

const label = (total: number) => {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return ["여유 시간", h && `${h}시간`, m && `${m}분`]
    .filter(Boolean)
    .join(" ");
};

// 화면 코드를 가져오지 않고 응답의 시각으로 직접 계산한다.
function expected(day: Day, p: Preferences) {
  let leave =
    day.day === 1 && minutes(p.arrival) > minutes(p.dayStart)
      ? minutes(p.arrival)
      : minutes(p.dayStart);
  const stops = [
    ...day.visits,
    {
      arrival: day.endArrival,
      departure: day.endArrival,
      travelMinutes: day.endTravelMinutes,
    },
  ];
  return stops.flatMap((s) => {
    const spare = minutes(s.arrival) - leave - s.travelMinutes;
    leave = minutes(s.departure);
    return spare >= 30 ? [label(spare)] : [];
  });
}

test("여유 시간이 일정표와 Markdown에 나온다", async ({ page }) => {
  const trip = await generate(page);
  const all = trip.itinerary.map((d) => expected(d, trip.preferences));
  expect(all.flat().length, "여유 시간이 있는 일정이어야 한다").toBeGreaterThan(
    0,
  );

  for (const [i, labels] of all.entries()) {
    await page.getByRole("tab", { name: `${i + 1}일차` }).click();
    const shown = page
      .getByRole("tabpanel", { name: `${i + 1}일차` })
      .getByText(/^여유 시간 /);
    await expect(shown).toHaveText(labels);
    await noHorizontalScroll(page);
  }

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Markdown 다운로드" }).click();
  const text = await readFile(await (await download).path(), "utf8");
  expect(text.match(/여유 시간 (\d+시간)?( ?\d+분)?/g)).toEqual(all.flat());
});
