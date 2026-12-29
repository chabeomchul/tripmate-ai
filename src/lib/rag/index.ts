import { tmpdir } from "node:os";
import path from "node:path";
import type { Document } from "@langchain/core/documents";
import { OpenAIEmbeddings } from "@langchain/openai";
import { categories, type Hit, type Place, type SearchOptions, type SearchResult } from "@/types";
import { config } from "@/lib/config";
import { RagIndex, cacheDirFor } from "./indexer";
import { LocalEmbeddings, localCacheKey, localSpec } from "./local";
import { MockEmbeddings } from "./mock";
import { places } from "./places";
import { expand, mentions, quotas, score, select } from "./rank";
import { ScoredRetriever, type Filter } from "./store";

export { places };

// 개발 서버가 모듈을 다시 읽어도 색인을 재사용한다.
const shared = globalThis as typeof globalThis & {
  tripRag?: Map<string, ReturnType<typeof create>>;
};
const indexes = (shared.tripRag ??= new Map<string, ReturnType<typeof create>>());

function create(kind: "mock" | "local" | "openai", model: string) {
  if (kind === "mock")
    return { index: new RagIndex({ places, model, embeddings: new MockEmbeddings() }), bonusScale: 1 };
  const root = path.join(process.cwd(), ".cache", "embeddings");
  const spec = kind === "local" ? localSpec(model) : undefined;
  const cacheKey = spec ? localCacheKey(spec) : JSON.stringify(["openai", model]);
  const embeddings = spec
    ? new LocalEmbeddings(spec)
    : new OpenAIEmbeddings({ model, apiKey: process.env.OPENAI_API_KEY });
  return {
    index: new RagIndex({
      places, model, cacheKey, embeddings,
      cacheDir: cacheDirFor(root, cacheKey),
      fallbackDir: cacheDirFor(path.join(tmpdir(), "tripmate", "embeddings"), cacheKey),
    }),
    bonusScale: spec?.bonusScale ?? 1,
  };
}

function current() {
  const { embeddingProvider: kind, embedding } = config();
  // 설정이 틀리거나 키가 없을 때 조용히 Mock으로 바꾸지 않는다. Mock은 명시적으로 켠 경우에만 쓴다.
  if (kind === "unknown") throw new Error("EMBEDDING_PROVIDER 값은 local 또는 openai여야 합니다.");
  if (kind === "openai" && !process.env.OPENAI_API_KEY?.trim())
    throw new Error("OPENAI_API_KEY가 설정되지 않았습니다.");
  const key = `${kind}:${embedding}`;
  let entry = indexes.get(key);
  if (!entry) indexes.set(key, (entry = create(kind, embedding)));
  return { ...entry, mock: kind === "mock" };
}

export async function ensureIndex(): Promise<{ cacheHits: number; embedded: number; model: string }> {
  const { index, mock } = current();
  const stats = await index.ensure();
  // Mock은 임베딩 API도 디스크 캐시도 쓰지 않으므로 0으로 보고한다.
  return mock ? { cacheHits: 0, embedded: 0, model: "Mock" } : stats;
}

function limit(topK: number | undefined) {
  const value = Math.floor(topK ?? Number(process.env.RAG_TOP_K || 20));
  return Number.isFinite(value) && value > 0 ? Math.min(value, 100) : 20;
}

function toHit(doc: Document): Hit {
  const { place, similarity } = doc.metadata as { place: Place; similarity: number };
  return { place, text: doc.pageContent, similarity, score: similarity };
}

export async function search(opts: SearchOptions): Promise<SearchResult> {
  const stats = await ensureIndex();
  const { index, bonusScale } = current();
  const topK = limit(opts.topK);
  const queries = expand(opts);
  await index.queries.prime(queries);

  // raw: 원본 질문만 사용한 순수 벡터 검색(필터·확장·재정렬 없음) — hits와 비교하는 기준.
  const raw = (await new ScoredRetriever(index.store, topK).invoke(opts.query)).map(toHit);

  // 필수 필터는 검색 단계에서 적용해 후보 자리를 낭비하지 않는다.
  const excluded = new Set(opts.exclude);
  const allowed: Filter = (doc) => {
    const place: Place = doc.metadata.place;
    return (
      (!opts.category || place.category === opts.category) &&
      (!opts.indoorOnly || place.indoor) &&
      (!opts.rainOnly || place.rainAvailable) &&
      !excluded.has(place.id) &&
      !excluded.has(place.name)
    );
  };

  // 확장 질문마다 검색하고 장소별 최고 유사도만 남겨 중복을 제거한다.
  const found = new Map<string, Hit>();
  const retrieve = async (k: number, filter: Filter) => {
    const retriever = new ScoredRetriever(index.store, k, filter);
    for (const docs of await Promise.all(queries.map((q) => retriever.invoke(q))))
      for (const hit of docs.map(toHit)) {
        if (hit.similarity < (opts.threshold ?? -1)) continue;
        const before = found.get(hit.place.id);
        if (!before || hit.similarity > before.similarity) found.set(hit.place.id, hit);
      }
  };
  const scale = Math.max(1, Math.ceil(topK / Object.values(quotas).reduce((a, b) => a + b, 0)));
  for (const category of opts.category ? [opts.category] : categories)
    await retrieve(
      opts.category ? Math.max(quotas[category], topK) : quotas[category] * scale,
      (doc) => doc.metadata.place.category === category && allowed(doc),
    );
  // 후보 컷은 유사도만 보므로, 질문에 태그가 적힌 장소는 재정렬 단계까지 따로 올린다.
  await retrieve(places.length, (doc) => mentions(doc.metadata.place, opts.query) > 0 && allowed(doc));
  // 필터 때문에 후보가 모자라면 카테고리 제한 없이 보충한다.
  if (found.size < topK) await retrieve(topK, allowed);

  const ranked = [...found.values()]
    .map((hit) => ({ ...hit, score: score(hit.place, hit.similarity, opts, bonusScale) }))
    .sort((a, b) => b.score - a.score || a.place.id.localeCompare(b.place.id));

  return { query: opts.query, queries, raw, hits: select(ranked, topK, opts), ...stats };
}
