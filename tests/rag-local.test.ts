import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PublicError, publicError } from "@/lib/ai/models";
import { places } from "@/lib/rag";
import { RagIndex, cacheDirFor } from "@/lib/rag/indexer";
import {
  LocalEmbeddings,
  cachedFirst,
  localCacheKey,
  localSpec,
  onlyHuggingFace,
  type Loader,
} from "@/lib/rag/local";
import { score } from "@/lib/rag/rank";

// 테스트 전용 대역 로더: 모델을 내려받지 않고 모델에 들어간 문장만 기록한다.
function fake() {
  const seen: string[] = [];
  let loads = 0;
  const loader: Loader = async () => {
    loads++;
    return async (texts) => {
      seen.push(...texts);
      return texts.map((t) => [t.length, 1]);
    };
  };
  return { seen, loader, loads: () => loads };
}
const e5 = localSpec("Xenova/multilingual-e5-small");

test("e5는 질문과 문서에 서로 다른 접두사를 붙인다", async () => {
  const { seen, loader } = fake();
  const embeddings = new LocalEmbeddings(e5, loader);
  await embeddings.embedDocuments(["장소"]);
  await embeddings.embedQuery("질문");
  await embeddings.embedQueries(["확장 질문"]);
  assert.deepEqual(seen, ["passage: 장소", "query: 질문", "query: 확장 질문"]);
  const mini = localSpec("Xenova/paraphrase-multilingual-MiniLM-L12-v2");
  assert.equal(mini.queryPrefix + mini.documentPrefix, "");
});

test("확장 질문을 미리 임베딩할 때도 질문 접두사를 쓴다", async (t) => {
  const { seen, loader } = fake();
  const index = new RagIndex({
    places: places.slice(0, 2),
    embeddings: new LocalEmbeddings(e5, loader),
    model: e5.id,
  });
  await index.ensure();
  seen.length = 0;
  await index.queries.prime(["바다", "숲"]);
  assert.deepEqual(seen, ["query: 바다", "query: 숲"]);
  t.diagnostic("ok");
});

test("동시에 요청해도 모델은 한 번만 불러온다", async () => {
  const { loader, loads } = fake();
  const embeddings = new LocalEmbeddings(e5, loader);
  await Promise.all([
    embeddings.embedQuery("a"),
    embeddings.embedQuery("b"),
    embeddings.embedDocuments(["c"]),
  ]);
  assert.equal(loads(), 1);
});

test("내려받기 실패는 원인을 한국어로 알리고 다음 호출에서 다시 시도한다", async () => {
  const { loader } = fake();
  let fail = true;
  const embeddings = new LocalEmbeddings(e5, async (spec) => {
    if (fail) throw new TypeError("fetch failed");
    return loader(spec);
  });
  await assert.rejects(embeddings.embedQuery("a"), (e) => {
    assert.ok(e instanceof PublicError);
    assert.match(publicError(e), /huggingface\.co.*내려받지 못했습니다/);
    return true;
  });
  fail = false;
  assert.deepEqual(await embeddings.embedQuery("a"), ["query: a".length, 1]);
});

test("내려받기는 huggingface.co만 허용하고 인증 헤더를 보내지 않는다", async () => {
  const calls: Headers[] = [];
  const fetcher = onlyHuggingFace(async (_url, init) => {
    calls.push(new Headers(init?.headers));
    return new Response("ok");
  });
  await fetcher("https://huggingface.co/a/b/resolve/main/x", {
    headers: { Authorization: "Bearer test" },
  });
  assert.equal(calls[0].has("authorization"), false);
  await assert.rejects(fetcher("https://example.com/x"), /huggingface\.co/);
  assert.equal(calls.length, 1);
});

test("모델, 양자화, 접두사, revision이 바뀌면 캐시 키가 바뀐다", () => {
  const changed = [
    { ...e5, id: "other/model" },
    { ...e5, dtype: "fp16" as const },
    { ...e5, queryPrefix: "" },
    { ...e5, documentPrefix: "" },
    { ...e5, revision: "main" },
  ].map(localCacheKey);
  assert.equal(new Set([localCacheKey(e5), ...changed]).size, 6);
  assert.match(e5.revision, /^[0-9a-f]{40}$/);
});

test("캐시 정리는 다른 모델의 캐시를 지우지 않는다", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rag-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const build = (cacheKey: string) =>
    new RagIndex({
      places: places.slice(0, 3),
      embeddings: new LocalEmbeddings(e5, fake().loader),
      model: "m",
      cacheKey,
      cacheDir: cacheDirFor(root, cacheKey),
    }).ensure();
  assert.equal((await build("openai:a")).embedded, 3);
  assert.equal((await build("local:b")).embedded, 3);
  assert.equal((await build("openai:a")).cacheHits, 3);
  assert.equal((await readdir(root)).length, 2);
});

test("가산점 배율은 점수만 바꾸고 배율 1은 기존 점수와 같다", () => {
  const free = places.find((p) => p.pricingType === "FREE")!;
  const options = { query: "무료 산책" };
  const base = score(free, 0.8, options);
  assert.equal(score(free, 0.8, options, 1), base);
  assert.ok(
    Math.abs(score(free, 0.8, options, 0.25) - (0.8 + (base - 0.8) * 0.25)) <
      1e-12,
  );
});

const live = process.env.RUN_LOCAL_MODEL_TESTS === "true";
test(
  "실제 로컬 모델: 뜻이 가까운 문장의 유사도가 더 높다",
  {
    skip: !live && "RUN_LOCAL_MODEL_TESTS=true 일 때만 실행(모델 내려받기)",
    timeout: 600000,
  },
  async () => {
    const embeddings = new LocalEmbeddings(e5);
    const q = await embeddings.embedQuery("상어를 볼 수 있는 곳");
    const [near, far] = await embeddings.embedDocuments([
      "대형 수조가 있는 아쿠아리움",
      "흑돼지 구이 식당",
    ]);
    const dot = (a: number[], b: number[]) =>
      a.reduce((n, v, i) => n + v * b[i], 0);
    assert.equal(q.length, 384);
    assert.ok(dot(q, near) > dot(q, far));
  },
);

test("받아 둔 모델은 네트워크 없이 불러오고, 없을 때만 내려받는다", async () => {
  const modes: boolean[] = [];
  const cached = await cachedFirst(async (localOnly) => {
    modes.push(localOnly);
    return "model";
  });
  assert.deepEqual([cached, modes], ["model", [true]]);
  modes.length = 0;
  await cachedFirst(async (localOnly) => {
    modes.push(localOnly);
    if (localOnly) throw new Error("not cached");
    return "model";
  });
  assert.deepEqual(modes, [true, false]);
  // 내려받기까지 실패하면 그 원인을 그대로 전달한다.
  await assert.rejects(
    cachedFirst(async (localOnly) => {
      throw new Error(localOnly ? "not cached" : "fetch failed");
    }),
    /fetch failed/,
  );
});

test("인덱싱은 벡터 캐시가 있어도 모델을 준비해, 첫 일정 생성 중에 내려받지 않게 한다", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rag-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () => {
    const model = fake();
    const index = new RagIndex({
      places: places.slice(0, 2),
      embeddings: new LocalEmbeddings(e5, model.loader),
      model: e5.id,
      cacheDir: root,
    });
    return { index, model };
  };
  await open().index.ensure();
  const warm = open();
  assert.equal((await warm.index.ensure()).cacheHits, 2);
  assert.equal(warm.model.loads(), 1);
});
