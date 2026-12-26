import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Embeddings } from "@langchain/core/embeddings";
import { places } from "@/lib/rag";
import { RagIndex } from "@/lib/rag/indexer";

// 테스트 전용 대역: 실제 OpenAI 호출 없이 임베딩 요청 횟수만 센다.
class CountingEmbeddings extends Embeddings {
  documents: string[] = [];
  constructor() {
    super({});
  }
  async embedDocuments(texts: string[]) {
    this.documents.push(...texts);
    return texts.map((t) => [t.length, 1, t.charCodeAt(0)]);
  }
  async embedQuery(text: string) {
    return [text.length, 1, text.charCodeAt(0)];
  }
}
const sample = places.slice(0, 5);
async function temp(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "rag-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function make(cacheDir: string, list = sample, model = "text-embedding-3-small") {
  const embeddings = new CountingEmbeddings();
  return { embeddings, index: new RagIndex({ places: list, embeddings, model, cacheDir }) };
}

test("재시작하면 디스크 캐시에서 복원한다", async (t) => {
  const dir = await temp(t);
  assert.deepEqual(await make(dir).index.ensure(), {
    cacheHits: 0, embedded: 5, model: "text-embedding-3-small",
  });
  const second = make(dir);
  assert.deepEqual(await second.index.ensure(), {
    cacheHits: 5, embedded: 0, model: "text-embedding-3-small",
  });
  assert.equal(second.embeddings.documents.length, 0);
});

test("변경분만 다시 임베딩하고 삭제분은 캐시에서 지운다", async (t) => {
  const dir = await temp(t);
  await make(dir).index.ensure();
  const changed = [{ ...sample[0], description: "바뀐 설명" }, ...sample.slice(1, 4)];
  const next = make(dir, changed);
  const result = await next.index.ensure();
  assert.equal(result.embedded, 1);
  assert.equal(result.cacheHits, 3);
  assert.equal((await readdir(dir)).length, 4);
});

test("모델이 바뀌면 캐시를 무효화한다", async (t) => {
  const dir = await temp(t);
  await make(dir).index.ensure();
  const result = await make(dir, sample, "text-embedding-3-large").index.ensure();
  assert.equal(result.embedded, 5);
  assert.equal(result.cacheHits, 0);
});

test("손상된 캐시 파일은 다시 만든다", async (t) => {
  const dir = await temp(t);
  await make(dir).index.ensure();
  const [file] = await readdir(dir);
  await writeFile(path.join(dir, file), "{broken");
  const result = await make(dir).index.ensure();
  assert.equal(result.embedded, 1);
  assert.equal(result.cacheHits, 4);
});

test("동시에 호출해도 한 번만 임베딩한다", async (t) => {
  const { embeddings, index } = make(await temp(t));
  await Promise.all([index.ensure(), index.ensure(), index.ensure()]);
  assert.equal(embeddings.documents.length, 5);
});

test("실패한 색인은 다음 호출에서 재시도한다", async (t) => {
  const { embeddings, index } = make(await temp(t));
  const original = embeddings.embedDocuments.bind(embeddings);
  embeddings.embedDocuments = async () => {
    throw new Error("network");
  };
  await assert.rejects(index.ensure());
  embeddings.embedDocuments = original;
  assert.equal((await index.ensure()).embedded, 5);
});
