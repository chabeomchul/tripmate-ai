"use client";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeMode, setupGuide } from "@/components/lib/ai-mode";
import { cn } from "@/components/lib/cn";
import { Notice } from "@/components/ui/notice";
import { useTripStore } from "@/stores/trip-store";

/** 모든 화면의 위쪽에서 AI 연결 상태와 일정 저장 문제를 알린다. */
export function StatusNotice() {
  return (
    <>
      <ModeNotice />
      <StorageNotice />
    </>
  );
}

/** 읽지 못한 일정 파일과 저장 실패. 지난 일정이 하나도 없어도 보여야 한다. */
function StorageNotice() {
  const warnings = useTripStore((s) => s.config?.storageWarnings);
  const reload = useTripStore((s) => s.loadConfig);
  if (!warnings?.length) return null;
  return (
    <div role="status" className="border-t border-white">
      <Notice
        tone="warning"
        className="rounded-none sm:px-6"
        title="일정 저장에 문제가 있습니다"
        action={
          // 서버는 설정을 다시 물을 때 저장과 읽기를 다시 시도한다.
          <Button variant="outline" size="sm" onClick={() => void reload()}>
            <RefreshCw />
            다시 확인
          </Button>
        }
      >
        <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5 wrap-anywhere">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      </Notice>
    </div>
  );
}

/** 실제 AI를 쓰는지, 쓸 수 있는 상태인지를 먼저 알린다. */
function ModeNotice() {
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
        {setupGuide(config)} 키가 없어도 자동으로 Mock으로 바꾸지 않습니다.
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
