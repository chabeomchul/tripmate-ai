import test from "node:test";
import assert from "node:assert/strict";
import { defaults, categories, type Preferences } from "@/types";
import { search, ensureIndex, places } from "@/lib/rag";
import evaluation from "@/data/rag-eval.json";

process.env.ENABLE_MOCK_MODE = "true";
delete process.env.RAG_TOP_K;
const trip: Preferences = {
  ...defaults,
  startDate: "2027-01-10",
  endDate: "2027-01-12",
  children: 2,
  interests: ["가족여행", "자연경관"],
};

test("Mock 모드는 API 임베딩을 사용했다고 보고하지 않는다", async () => {
  assert.deepEqual(await ensureIndex(), { cacheHits: 0, embedded: 0, model: "Mock" });
  const result = await search({ query: "바다 카페" });
  assert.equal(result.model, "Mock");
  assert.equal(result.embedded, 0);
});

test("API 키가 없는 실제 모드는 Mock으로 대체하지 않고 실패한다", async (t) => {
  const key = process.env.OPENAI_API_KEY;
  process.env.ENABLE_MOCK_MODE = "false";
  delete process.env.OPENAI_API_KEY;
  t.after(() => {
    process.env.ENABLE_MOCK_MODE = "true";
    if (key !== undefined) process.env.OPENAI_API_KEY = key;
  });
  await assert.rejects(search({ query: "바다" }), /OPENAI_API_KEY/);
});

test("기본 topK는 20이고 환경 변수와 명시값을 따른다", async (t) => {
  assert.equal((await search({ query: "제주" })).hits.length, 20);
  process.env.RAG_TOP_K = "7";
  t.after(() => delete process.env.RAG_TOP_K);
  assert.equal((await search({ query: "제주" })).hits.length, 7);
  assert.equal((await search({ query: "제주", topK: 3 })).hits.length, 3);
  assert.equal((await search({ query: "제주", topK: 100 })).hits.length, 100);
});

test("필수 필터는 모든 결과에 적용되고 중복이 없다", async () => {
  const free = places.find((p) => p.category === "indoor")!;
  const { hits } = await search({
    query: "체험", indoorOnly: true, rainOnly: true, exclude: [free.id], topK: 50,
  });
  assert.ok(hits.length > 0);
  assert.ok(hits.every((h) => h.place.indoor && h.place.rainAvailable));
  assert.ok(hits.every((h) => h.place.id !== free.id));
  assert.equal(new Set(hits.map((h) => h.place.id)).size, hits.length);
  const cafes = await search({ query: "바다", category: "cafe", topK: 15 });
  assert.equal(cafes.hits.length, 15);
  assert.ok(cafes.hits.every((h) => h.place.category === "cafe"));
  const named = await search({ query: free.name, exclude: [free.name] });
  assert.ok(named.hits.every((h) => h.place.name !== free.name));
});

test("임계값은 유사도 기준이며 결과가 없으면 빈 배열이다", async () => {
  const { hits } = await search({ query: "카트 체험", threshold: 0.2 });
  assert.ok(hits.every((h) => h.similarity >= 0.2));
  assert.deepEqual((await search({ query: "카트", threshold: 1 })).hits, []);
});

test("원본 검색과 최종 결과, 유사도와 점수를 구분한다", async () => {
  const result = await search({ query: "비 오는 날 중학생 가족 실내 체험", rainOnly: true });
  assert.equal(result.query, "비 오는 날 중학생 가족 실내 체험");
  assert.equal(result.queries[0], result.query);
  assert.ok(result.queries.length > 1);
  assert.equal(result.raw.length, 20);
  assert.ok(result.raw.every((h) => h.score === h.similarity));
  assert.ok(result.hits.some((h) => h.score !== h.similarity));
  const scores = result.hits.map((h) => h.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  assert.ok(result.hits[0].text.includes(result.hits[0].place.name));
});

test("preferFree는 무료 장소를 앞으로 올린다", async () => {
  const count = async (preferFree: boolean) =>
    (await search({ query: "산책", preferFree, topK: 10 })).hits.filter(
      (h) => h.place.pricingType === "FREE",
    ).length;
  assert.ok((await count(true)) >= (await count(false)));
  assert.ok((await count(true)) >= 7);
});

test("일정용 검색은 카테고리를 고르게 담고 숙소를 확보한다", async () => {
  for (const topK of [20, 8]) {
    const { hits } = await search({ query: "카페", preferences: trip, topK });
    assert.equal(hits.length, topK);
    for (const c of categories)
      assert.ok(hits.some((h) => h.place.category === c), `${topK} ${c}`);
  }
  const tiny = await search({ query: "카페", preferences: trip, topK: 2 });
  assert.equal(tiny.hits.length, 2);
  assert.ok(tiny.hits.some((h) => h.place.category === "hotel"));
});

test("평가 질문 20개의 Hit Rate@5를 측정한다 (Mock)", async (t) => {
  assert.equal(evaluation.length, 20);
  const ids = new Set(places.map((p) => p.id));
  let hit = 0;
  for (const item of evaluation) {
    assert.ok(item.expectedIds.length && item.expectedIds.every((id) => ids.has(id)));
    const { hits } = await search({ query: item.question, topK: 5 });
    if (hits.some((h) => item.expectedIds.includes(h.place.id))) hit++;
    else t.diagnostic(`miss: ${item.question} -> ${hits.map((h) => h.place.id)}`);
  }
  t.diagnostic(`Mock Hit Rate@5 = ${hit}/20`);
  assert.ok(hit / 20 >= 0.7);
});

test("질문에 태그가 그대로 있으면 가족 조건에 밀리지 않는다", async () => {
  const { hits } = await search({ query: "아이들과 카트 타고 싶어요", topK: 5 });
  assert.ok(hits.filter((h) => h.place.tags.includes("카트")).length >= 2);
});
