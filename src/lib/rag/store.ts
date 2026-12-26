import { Document } from "@langchain/core/documents";
import { Embeddings, type EmbeddingsInterface } from "@langchain/core/embeddings";
import { BaseRetriever } from "@langchain/core/retrievers";
import { VectorStore } from "@langchain/core/vectorstores";

export type Filter = (doc: Document) => boolean;

// 코사인 유사도: 벡터의 길이를 제외하고 방향이 얼마나 비슷한지(-1~1) 잰다.
export function cosine(a: number[], b: number[]) {
  if (a.length !== b.length) throw new Error("임베딩 차원이 일치하지 않습니다.");
  let dot = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    x += a[i] * a[i];
    y += b[i] * b[i];
  }
  return x && y ? Math.max(-1, Math.min(1, dot / Math.sqrt(x * y))) : 0;
}

// LangChain VectorStore 규약을 구현한 인메모리 저장소. 다른 벡터DB로 교체할 수 있는 경계다.
export class CosineVectorStore extends VectorStore {
  private rows: { vector: number[]; doc: Document }[] = [];
  constructor(embeddings: EmbeddingsInterface) {
    super(embeddings, {});
  }
  _vectorstoreType() {
    return "tripmate-memory";
  }
  async addVectors(vectors: number[][], documents: Document[]) {
    documents.forEach((doc, i) => this.rows.push({ vector: vectors[i], doc }));
  }
  async addDocuments(documents: Document[]) {
    const vectors = await this.embeddings.embedDocuments(documents.map((d) => d.pageContent));
    await this.addVectors(vectors, documents);
  }
  async similaritySearchVectorWithScore(
    query: number[],
    k: number,
    filter?: this["FilterType"],
  ): Promise<[Document, number][]> {
    const accept = filter as Filter | undefined;
    return this.rows
      .filter((r) => !accept || accept(r.doc))
      .map((r): [Document, number] => [r.doc, cosine(query, r.vector)])
      .sort((a, b) => b[1] - a[1])
      .slice(0, k);
  }
}

// LangChain Retriever: invoke(질문)하면 유사도를 metadata에 담은 Document를 돌려준다.
export class ScoredRetriever extends BaseRetriever {
  lc_namespace = ["tripmate", "rag"];
  constructor(
    private store: CosineVectorStore,
    private k: number,
    private accept?: Filter,
  ) {
    super();
  }
  async _getRelevantDocuments(query: string) {
    const vector = await this.store.embeddings.embedQuery(query);
    const found = await this.store.similaritySearchVectorWithScore(vector, this.k, this.accept);
    return found.map(
      ([doc, similarity]) =>
        new Document({
          pageContent: doc.pageContent,
          metadata: { ...doc.metadata, similarity },
        }),
    );
  }
}

// 질문과 문서를 다르게 임베딩하는 모델(e5)은 질문 여러 개용 메서드를 따로 제공한다.
type QueryBatch = EmbeddingsInterface & {
  embedQueries?: (texts: string[]) => Promise<number[][]>;
};

// 여러 카테고리에서 같은 질문을 반복 검색하므로 질문 벡터를 재사용해 API 호출을 줄인다.
export class QueryMemo extends Embeddings {
  private memo = new Map<string, number[]>();
  constructor(private base: QueryBatch) {
    super({});
  }
  embedDocuments(texts: string[]) {
    return this.base.embedDocuments(texts);
  }
  // 확장 질문들을 한 번의 배치 요청으로 미리 임베딩한다.
  async prime(queries: string[]) {
    const missing = queries.filter((q) => !this.memo.has(q));
    if (!missing.length) return;
    const vectors = await (this.base.embedQueries?.(missing) ?? this.base.embedDocuments(missing));
    missing.forEach((q, i) => this.memo.set(q, vectors[i]));
    while (this.memo.size > 200) this.memo.delete(this.memo.keys().next().value!);
  }
  async embedQuery(text: string) {
    return this.memo.get(text) ?? this.base.embedQuery(text);
  }
}
