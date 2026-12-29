import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Document } from "@langchain/core/documents";
import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import type { Place } from "@/types";
import { CosineVectorStore, QueryMemo } from "./store";

const labels = {
  attraction: "관광지", restaurant: "음식점", cafe: "카페",
  activity: "액티비티", indoor: "실내 명소", hotel: "숙소",
};

// 임베딩 대상 문장. 이 문장이 바뀐 장소만 다시 임베딩한다.
export function toDocument(place: Place) {
  const conditions = [
    place.indoor ? "실내" : "야외",
    place.rainAvailable ? "비 오는 날 이용 가능" : "우천 제한",
    place.pricingType === "FREE" ? "무료" : "유료",
  ];
  return new Document({
    pageContent: [
      place.name,
      `분류: ${labels[place.category]} / 지역: ${place.region}`,
      place.description,
      `태그: ${place.tags.join(", ")}`,
      `조건: ${conditions.join(", ")}`,
    ].join("\n"),
    metadata: { place },
  });
}

type Options = {
  places: Place[];
  embeddings: EmbeddingsInterface;
  model: string; // 화면에 보여 줄 모델 이름
  cacheKey?: string; // 벡터 값을 결정하는 설정 전체. 생략하면 model과 같다.
  cacheDir?: string; // 없으면 디스크에 저장하지 않는다(Mock).
  fallbackDir?: string; // cacheDir에 쓸 수 없을 때(읽기 전용 배포) 쓰는 폴더
};

// 모델마다 폴더를 나눠, 한 모델의 캐시 정리가 다른 모델의 벡터를 지우지 않게 한다.
export const cacheDirFor = (root: string, cacheKey: string) =>
  path.join(root, createHash("sha256").update(cacheKey).digest("hex").slice(0, 16));

export class RagIndex {
  private pending?: Promise<{ cacheHits: number; embedded: number }>;
  private ready = false;
  readonly queries: QueryMemo;
  store: CosineVectorStore;
  constructor(private options: Options) {
    this.queries = new QueryMemo(options.embeddings);
    this.store = new CosineVectorStore(this.queries);
  }

  async ensure() {
    const { model, places } = this.options;
    if (this.ready) return { cacheHits: places.length, embedded: 0, model };
    // 동시 요청은 같은 Promise를 기다려 중복 임베딩(비용)을 막는다. 실패하면 다음에 재시도한다.
    this.pending ??= this.build().catch((error) => {
      this.pending = undefined;
      throw error;
    });
    return { ...(await this.pending), model };
  }

  private async build() {
    const { places, embeddings, model, cacheKey = model } = this.options;
    // 로컬 모델은 캐시된 벡터만 있어도 질문 임베딩에 필요하므로 여기서 준비한다.
    await (embeddings as { ready?: () => Promise<void> }).ready?.();
    const documents = places.map(toDocument);
    // 임베딩 설정을 해시에 포함하므로 모델·양자화·접두사가 바뀌면 기존 벡터는 자동으로 무효화된다.
    const keys = documents.map((d) =>
      createHash("sha256").update(JSON.stringify([cacheKey, d.pageContent])).digest("hex"),
    );
    const vectors = await Promise.all(keys.map((key) => this.read(key)));
    const missing = vectors.flatMap((v, i) => (v ? [] : [i]));
    if (missing.length) {
      const created = await embeddings.embedDocuments(missing.map((i) => documents[i].pageContent));
      if (created.length !== missing.length || !created.every(isVector))
        throw new Error("임베딩 응답 형식이 올바르지 않습니다.");
      await Promise.all(
        missing.map((i, n) => {
          vectors[i] = created[n];
          return this.write(keys[i], created[n]);
        }),
      );
    }
    const store = new CosineVectorStore(this.queries);
    await store.addVectors(vectors as number[][], documents);
    await this.prune(new Set(keys.map((k) => k + ".json")));
    this.store = store;
    this.ready = true;
    return { cacheHits: places.length - missing.length, embedded: missing.length };
  }

  private dirs() {
    const { cacheDir, fallbackDir } = this.options;
    return cacheDir ? [cacheDir, ...(fallbackDir ? [fallbackDir] : [])] : [];
  }

  private async read(key: string): Promise<number[] | undefined> {
    for (const dir of this.dirs()) {
      try {
        const value: unknown = JSON.parse(await readFile(path.join(dir, key + ".json"), "utf8"));
        if (isVector(value)) return value;
      } catch {
        // 파일이 없거나 손상되면 다음 폴더를 보고, 없으면 캐시 미스로 처리한다.
      }
    }
  }

  // 캐시는 있으면 좋은 것일 뿐이라, 어디에도 쓰지 못해도 검색은 계속한다.
  private async write(key: string, vector: number[]) {
    for (const dir of this.dirs()) {
      try {
        await this.writeTo(dir, key, vector);
        return;
      } catch (error) {
        console.warn(`임베딩 캐시를 저장하지 못했습니다(${(error as NodeJS.ErrnoException).code}).`);
      }
    }
  }

  // 임시 파일에 쓴 뒤 rename하여, 중간에 끊겨도 반쪽짜리 캐시가 남지 않게 한다.
  private async writeTo(dir: string, key: string, vector: number[]) {
    await mkdir(dir, { recursive: true });
    const temp = path.join(dir, `${key}.${randomUUID()}.tmp`);
    await writeFile(temp, JSON.stringify(vector));
    try {
      await rename(temp, path.join(dir, key + ".json"));
    } catch (error) {
      await rm(temp, { force: true });
      // Windows에서는 다른 프로세스가 먼저 저장하면 rename이 실패할 수 있다.
      if (!(await this.read(key))) throw error;
    }
  }

  // 삭제·변경된 장소의 캐시 파일을 정리한다. 이 모듈이 만든 이름만 지운다.
  private async prune(keep: Set<string>) {
    for (const dir of this.dirs()) {
      try {
        const stale = (await readdir(dir)).filter((f) => /^[0-9a-f]{64}\.json$/.test(f) && !keep.has(f));
        await Promise.all(stale.map((f) => rm(path.join(dir, f), { force: true })));
      } catch {
        // 폴더가 없거나 읽기 전용이면 정리를 건너뛴다.
      }
    }
  }
}

function isVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.every((n) => Number.isFinite(n));
}
