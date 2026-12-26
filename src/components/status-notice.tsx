"use client";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeMode, missingKeyGuide } from "@/components/lib/ai-mode";
import { cn } from "@/components/lib/cn";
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
  if (!config) return null;
  if (!config.configured)
    return (
      <Notice
        tone="warning"
        className="rounded-none sm:px-6"
        title="AI 연결 설정이 필요합니다"
      >
        {missingKeyGuide(config)} 키가 없어도 자동으로 Mock으로 바꾸지 않습니다.
      </Notice>
    );
  const { kind, title, detail } = describeMode(config);
  return (
    <p
      className={cn(
        "px-4 py-2 text-center text-sm",
        kind === "real" ? "bg-shallow" : "bg-tewak-soft",
      )}
    >
      <strong className="mr-2">{title}</strong>
      <span className="inline-block">{detail}</span>
    </p>
  );
}
