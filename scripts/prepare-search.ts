// 앱을 열기 전에 임베딩 모델을 받고 장소를 색인해 둔다. 그래야 첫 사용자가 내려받기를 기다리지 않는다.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { config } from "@/lib/config";
import { ensureIndex, places, search } from "@/lib/rag";
import { cacheDirFor } from "@/lib/rag/indexer";
import { localCacheKey, localSpec, modelDir } from "@/lib/rag/local";

// 배포는 여기서 만든 파일을 그대로 싣는다. 저장에 실패해도 검색은 되므로 따로 확인한다.
function assertSaved(model: string) {
  const spec = localSpec(model);
  const root = path.join(process.cwd(), ".cache");
  const vectors = cacheDirFor(path.join(root, "embeddings"), localCacheKey(spec));
  if (
    !modelDir(spec).startsWith(root) ||
    !existsSync(vectors) ||
    readdirSync(vectors).filter((f) => f.endsWith(".json")).length < places.length
  )
    throw new Error(".cache에 모델이나 색인을 저장하지 못했습니다.");
}

async function main() {
  const {
    embedding,
    embeddingProvider,
    placeData,
    placeDataError,
    invalidSettings,
  } = config();
  if (invalidSettings.length || placeDataError)
    throw new Error(
      placeDataError ?? `설정값을 확인하세요: ${invalidSettings.join(", ")}`,
    );
  if (embeddingProvider !== "local")
    throw new Error("EMBEDDING_PROVIDER=local일 때만 씁니다.");
  const stats = await ensureIndex();
  const { hits } = await search({ query: "비 오는 날 아이와 갈 만한 실내" });
  if (!hits.length) throw new Error("검색 결과가 없습니다.");
  assertSaved(embedding);
  console.log(
    `검색 준비 완료: ${stats.model}, 장소 자료 ${placeData}, 새로 색인 ${stats.embedded}건, 재사용 ${stats.cacheHits}건, 메모리 ${Math.round(process.memoryUsage().rss / 1048576)}MB`,
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
