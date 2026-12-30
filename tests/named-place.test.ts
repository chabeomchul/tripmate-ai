// 이름을 말한 장소의 안내가 확정된 일정과 맞는지 두 장소 자료에서 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { family } from "./helpers";

process.env.PLACE_DATA ??= "tour";
process.env.ENABLE_MOCK_MODE = "true";
globalThis.fetch = async () => {
  throw new Error("Mock 테스트에서 네트워크 호출 금지");
};
const failed = "반영하지 못한 요청: ";
const bare = (name: string) => name.replace(/\[.*?\]|\(.*?\)/g, "").trim();

async function talk(notes: string) {
  const { runTrip } = await import("../src/lib/graph");
  const threadId = crypto.randomUUID();
  const run = (input: Parameters<typeof runTrip>[0]["input"]) =>
    runTrip({
      input,
      sessionId: threadId,
      threadId,
      runId: crypto.randomUUID(),
      emit: () => {},
    });
  const trip = await run({ preferences: family({ notes }) });
  assert.ok(trip.isValid, trip.finalResponse);
  return {
    trip,
    names: trip.itinerary.flatMap((d) =>
      d.visits.map((v) => bare(v.place.name)),
    ),
    chat: async (message: string) =>
      (await run({ threadId, action: "chat", message })).finalResponse,
  };
}

test("메모에 이름을 쓴 장소는 일정에 없을 때만 반영하지 못했다고 알린다", async () => {
  const { places } = await import("../src/lib/rag");
  const seen = new Set<boolean>();
  for (const { name } of places
    .filter((p) => p.category === "attraction")
    .slice(0, 5)) {
    const notes = `${bare(name)}에 가고 싶어요`;
    const { trip, names } = await talk(notes);
    const placed = names.includes(bare(name));
    seen.add(placed);
    assert.equal(
      trip.finalResponse.includes(failed),
      !placed,
      trip.finalResponse,
    );
  }
  assert.deepEqual([...seen].sort(), [false, true]);
});

test("채팅에서 이름을 말한 장소도 지금 일정과 비교해 알린다", async () => {
  const { places } = await import("../src/lib/rag");
  const { names, chat } = await talk("");
  // "박물관"처럼 종류가 든 이름은 Mock이 그 종류를 추가하라는 말로 읽는다.
  const [here, too] = names.filter(
    (name) => !/카페|커피|식당|맛집|관$|전시|체험|비/.test(name),
  );
  const missing = places
    .map((p) => bare(p.name))
    .find(
      (name) =>
        name === "쇠소깍" || (name === "성산일출봉" && !names.includes(name)),
    )!;

  for (const message of [
    `${here}에 가고 싶어요`,
    `${here}, ${too}도 보고 싶어요`,
  ]) {
    const reply = await chat(message);
    assert.doesNotMatch(reply, /반영하지 못한|찾지 못했습니다/, message);
  }
  const part = await chat(`${here}과 ${missing}을 보고 싶어요`);
  assert.ok(part.includes(`${failed}${missing} 방문`), part);
  assert.ok(!part.includes(here), part);

  // 일정에 있어도 이름 말고 다른 조건이 있거나 가기 싫다는 말이면 들어준 것으로 보지 않는다.
  for (const message of [
    `${missing}에 가고 싶어요`,
    `${here}에 새벽에 가고 싶어요`,
    `${here}에 가고 싶지 않아요`,
    `${here}과 가나다라폭포에 가고 싶어요`,
    "가나다라폭포에 가고 싶어요",
  ])
    assert.ok((await chat(message)).includes(failed + message), message);
  const refused = await chat(`${here}, 가나다라폭포는 빼 주세요`);
  assert.ok(refused.includes(failed + here), refused);

  assert.match(
    await chat(`${here}은 빼 주세요`),
    new RegExp("제외: .*" + here),
  );
});
