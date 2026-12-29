// 실제 장소 자료에서 교체 버튼을 확인한다. 자료는 매주 바뀌므로 장소 이름 대신 지켜야 할 규칙을 검사한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Log, Trip } from "../src/types";
import { family } from "./helpers";

process.env.PLACE_DATA = "tour";
process.env.ENABLE_MOCK_MODE = "true";

test("실제 자료: 어느 곳을 교체해도 넣은 장소를 도로 빼거나 다른 날을 바꾸지 않는다", async () => {
  const { runTrip } = await import("../src/lib/graph");
  const talk = () => {
    const threadId = crypto.randomUUID();
    const logs: Log[] = [];
    const run = (input: Parameters<typeof runTrip>[0]["input"]) =>
      runTrip({
        input,
        sessionId: threadId,
        threadId,
        runId: crypto.randomUUID(),
        emit: (log) => logs.push(log),
      });
    return { threadId, run, logs };
  };
  const preferences = family({ budget: 600000 });
  const first = await talk().run({ preferences });
  assert.ok(first.isValid, first.finalResponse);
  for (const { day, visits } of first.itinerary)
    for (const { place } of visits) {
      const { threadId, run, logs } = talk();
      const a = await run({ preferences });
      logs.length = 0;
      const b = await run({
        threadId,
        action: "replace",
        placeId: place.id,
        message: "",
      });
      const name = `${day}일차 ${place.name}: ${b.finalResponse}`;
      // 시간이 맞는 곳이 없어 처음부터 못 넣은 경우와, 넣었다가 예산 때문에 뺀 경우를 구분한다.
      const shortage = logs
        .filter((l) => l.nodeName === "validateItinerary" && l.output)
        .map((l) => JSON.stringify(l.output).includes("교체 장소 부족"));
      assert.ok(shortage.length > 0);
      if (!shortage[0]) assert.ok(!shortage.includes(true), name);
      const others = (t: Trip) => t.itinerary.filter((d) => d.day !== day);
      assert.deepEqual(others(b), others(a), name);
      assert.equal(b.hotel?.id, a.hotel?.id, name);
    }
});
