"use client";
import { useState } from "react";
import Link from "next/link";
import { LoaderCircle } from "lucide-react";
import { providerName } from "@/components/lib/ai-mode";
import { cn } from "@/components/lib/cn";
import { Button } from "@/components/ui/button";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { useTripStore } from "@/stores/trip-store";
import { KnowledgeBrowser } from "./knowledge-browser";
import { RagLab } from "./rag-lab";
import { WorkflowPanel } from "./workflow-panel";

const tabs = [
  { value: "rag", label: "RAG 검색 실험실" },
  { value: "data", label: "장소 데이터" },
  { value: "graph", label: "LangGraph 실행" },
] as const;
type Tab = (typeof tabs)[number]["value"];

export function DevConsole() {
  const config = useTripStore((s) => s.config);
  const configError = useTripStore((s) => s.configError);
  const [tab, setTab] = useState<Tab>("rag");

  if (!config)
    return (
      <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-24 text-basalt sm:px-6">
        {configError ? (
          "설정을 불러와야 개발자 모드를 열 수 있습니다."
        ) : (
          <>
            <LoaderCircle className="size-5 animate-spin" aria-hidden />
            설정을 불러오는 중입니다.
          </>
        )}
      </div>
    );
  if (!config.debug)
    return (
      <div className="mx-auto max-w-xl px-4 py-24">
        <h1 className="text-2xl font-bold">이 화면은 사용할 수 없습니다</h1>
        <Button asChild className="mt-6">
          <Link href="/">일정 만들기로 이동</Link>
        </Button>
      </div>
    );
  return (
    <div className="mx-auto max-w-6xl px-4 pt-8 sm:px-6 sm:pt-12">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div>
          <h1 className="text-3xl font-extrabold sm:text-4xl">개발자 모드</h1>
          <p className="mt-1.5 max-w-xl text-basalt">
            장소를 어떻게 찾고 어떤 순서로 일정을 만드는지 실제 실행 기록으로
            확인합니다.
          </p>
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <Meta
            label="생성 모델"
            value={
              config.mock
                ? "Mock"
                : providerName(config.provider) +
                  (config.model && ` (${config.model})`)
            }
          />
          <Meta
            label="임베딩 모델"
            value={
              config.embeddingProvider === "local"
                ? `로컬 (${config.embedding})`
                : config.embedding
            }
          />
          <div>
            <dt className="text-basalt">실시간 연결</dt>
            <dd>
              <ConnectionStatus />
            </dd>
          </div>
        </dl>
      </div>
      <Tabs
        id="dev"
        label="개발자 도구"
        tabs={tabs}
        value={tab}
        onChange={setTab}
        className="mt-8"
      />
      {/* 실험 조건과 결과가 탭을 옮겨도 남도록 숨기기만 한다. 그래프는 크기를 재야 해서 열 때 그린다. */}
      <div hidden={tab !== "rag"}>
        <TabPanel id="dev" value="rag" className="pt-6">
          <RagLab />
        </TabPanel>
      </div>
      {tab === "data" && (
        <TabPanel id="dev" value="data" className="pt-6">
          <KnowledgeBrowser />
        </TabPanel>
      )}
      {tab === "graph" && (
        <TabPanel id="dev" value="graph" className="pt-6">
          <WorkflowPanel />
        </TabPanel>
      )}
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-basalt">{label}</dt>
      <dd className="font-semibold wrap-anywhere">{value}</dd>
    </div>
  );
}

const connections = {
  idle: ["대기 중", "bg-basalt/40"],
  streaming: ["이벤트 수신 중", "bg-lagoon animate-pulse"],
  success: ["수신 완료", "bg-lagoon"],
  error: ["중단됨", "bg-danger"],
} as const;
export function ConnectionStatus() {
  const status = useTripStore((s) => s.run.status);
  const events = useTripStore((s) => s.run.logs.length);
  const [label, dot] = connections[status];
  return (
    <span role="status" className="flex items-center gap-2 font-semibold">
      <span className={cn("size-2.5 rounded-full", dot)} aria-hidden />
      {label}
      {events > 0 && (
        <span className="font-normal text-basalt">노드 실행 {events}건</span>
      )}
    </span>
  );
}
