"use client";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { useTripStore } from "@/stores/trip-store";

/** 실제 AI를 쓰는지, 쓸 수 있는 상태인지를 모든 화면에서 먼저 알린다. */
export function StatusNotice() {
  const config = useTripStore((s) => s.config);
  const error = useTripStore((s) => s.configError);
  const reload = useTripStore((s) => s.loadConfig);
  if (error)
    return (
      <Notice
        tone="error"
        className="rounded-none sm:px-6"
        title="설정을 불러오지 못했습니다"
        action={
          <Button variant="outline" size="sm" onClick={() => void reload()}>
            <RefreshCw />
            다시 불러오기
          </Button>
        }
      >
        {error}
      </Notice>
    );
  if (config?.mock)
    return (
      <p className="bg-tewak-soft px-4 py-2 text-center text-sm">
        <strong>Mock 모드</strong>입니다. 실제 AI를 사용하지 않고 정해진
        규칙으로 만든 결과를 보여 줍니다.
      </p>
    );
  if (config && !config.configured)
    return (
      <Notice
        tone="warning"
        className="rounded-none sm:px-6"
        title="AI 연결 설정이 필요합니다"
      >
        서버의 .env.local에 OPENAI_API_KEY를 넣거나 ENABLE_MOCK_MODE=true로 바꾼
        뒤 서버를 다시 시작하세요.
      </Notice>
    );
  return null;
}
