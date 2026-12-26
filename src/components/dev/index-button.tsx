"use client";
import { useState } from "react";
import { DatabaseZap, LoaderCircle } from "lucide-react";
import { errorMessage, postJson } from "@/hooks/api";
import { localWaitHint } from "@/components/lib/ai-mode";
import { withSession } from "@/components/lib/workflow";
import { Button } from "@/components/ui/button";
import { useTripStore } from "@/stores/trip-store";

type IndexResult = { cacheHits: number; embedded: number; model: string };

export function IndexButton() {
  const configured = useTripStore((s) => s.config?.configured);
  const embedding = useTripStore((s) => s.config?.embeddingProvider);
  const loadConfig = useTripStore((s) => s.loadConfig);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<IndexResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(
        await withSession(
          () => postJson<IndexResult>("knowledge/index"),
          loadConfig,
        ),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button
        variant="outline"
        disabled={busy || !configured}
        onClick={() => void run()}
      >
        {busy ? <LoaderCircle className="animate-spin" /> : <DatabaseZap />}
        {busy ? "인덱싱하는 중" : "데이터 인덱싱"}
      </Button>
      <p role="status" className="text-sm text-basalt">
        {busy && embedding === "local" && localWaitHint}
        {result &&
          (embedding === "mock"
            ? "인덱싱을 마쳤습니다. 검색이 Mock이라 임베딩 API를 호출하지 않았습니다."
            : `인덱싱을 마쳤습니다. 캐시 재사용 ${result.cacheHits}건, 새 임베딩 ${result.embedded}건 (${result.model}).${embedding === "local" ? " 서버 PC에서 계산해 외부 API를 호출하지 않았습니다." : ""}`)}
        {error && <span className="text-danger">{error}</span>}
      </p>
    </div>
  );
}
