"use client";
import { useState } from "react";
import type { Log } from "@/types";
import { durationLabel } from "@/components/lib/format";
import { nodeLabel, readStateDiff } from "@/components/lib/workflow";
import { StatusIcon } from "@/components/trip/run-progress";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { controlClass } from "@/components/ui/field";
import { JsonView } from "./json-view";

const timeFormat = new Intl.DateTimeFormat("ko-KR", { timeStyle: "medium" });

type InspectorProps = {
  log: Log;
  executions: Log[];
  onSelect: (executionId: string) => void;
};
export function NodeInspector({ log, executions, onSelect }: InspectorProps) {
  const [tab, setTab] = useState<"io" | "diff" | "tools">("diff");
  const changes = readStateDiff(log.stateDiff);
  const tools = log.tools ?? [];
  const tokens = log.tokenUsage;
  return (
    <section aria-label="노드 상세" className="min-w-0 rounded-2xl border p-5">
      <div className="flex flex-wrap items-center gap-2.5">
        <StatusIcon status={log.status} />
        <h3 className="text-lg font-bold">{nodeLabel(log.nodeName)}</h3>
        <span className="text-sm text-basalt">{log.nodeName}</span>
      </div>
      {executions.length > 1 && (
        <div className="mt-3">
          <label htmlFor="execution" className="text-sm font-semibold">
            실행 회차
          </label>
          <select
            id="execution"
            className={`${controlClass} mt-1`}
            value={log.nodeExecutionId}
            onChange={(e) => onSelect(e.target.value)}
          >
            {executions.map((e, i) => (
              <option key={e.nodeExecutionId} value={e.nodeExecutionId}>
                {i + 1}번째 실행, {durationLabel(e.durationMs)}
              </option>
            ))}
          </select>
        </div>
      )}
      {log.message && <p className="mt-3 text-[15px]">{log.message}</p>}
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <Item label="시작" value={timeFormat.format(new Date(log.startedAt))} />
        <Item label="걸린 시간" value={durationLabel(log.durationMs)} />
        <Item label="재시도" value={`${log.retryCount}회`} />
        <Item
          label="토큰"
          value={
            tokens
              ? `${tokens.total.toLocaleString()}개 (입력 ${tokens.input.toLocaleString()}, 출력 ${tokens.output.toLocaleString()})`
              : "사용 기록 없음"
          }
        />
        <div className="col-span-2">
          <dt className="text-basalt">다음 노드</dt>
          <dd className="font-semibold">
            {log.nextNode ? nodeLabel(log.nextNode) : "기록 없음"}
            {log.branchReason && (
              <span className="block font-normal">
                이유: {log.branchReason}
              </span>
            )}
          </dd>
        </div>
      </dl>
      <Tabs
        id="node"
        label="노드 기록"
        className="mt-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "diff", label: `State Diff ${changes.length}` },
          { value: "io", label: "입력과 출력" },
          { value: "tools", label: `Tool ${tools.length}` },
        ]}
      />
      <TabPanel
        id="node"
        value={tab}
        className="max-h-[32rem] overflow-y-auto pt-4"
      >
        {tab === "io" && (
          <div className="space-y-5">
            <Block title="입력" value={log.input} />
            <Block title="출력" value={log.output} />
          </div>
        )}
        {tab === "diff" &&
          (changes.length ? (
            <ul className="space-y-5">
              {changes.map((c) => (
                <li key={c.key}>
                  <h4 className="font-bold">{c.key}</h4>
                  {c.paired ? (
                    <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
                      <div className="min-w-0 rounded-lg bg-foam p-3">
                        <p className="mb-1 text-sm text-basalt">이전</p>
                        <JsonView value={c.before} />
                      </div>
                      <div className="min-w-0 rounded-lg bg-shallow p-3">
                        <p className="mb-1 text-sm text-basalt">이후</p>
                        <JsonView value={c.after} />
                      </div>
                    </div>
                  ) : (
                    <div className="mt-1.5 rounded-lg bg-shallow p-3">
                      <JsonView value={c.after} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-basalt">바뀐 상태가 없습니다.</p>
          ))}
        {tab === "tools" &&
          (tools.length ? (
            <ol className="space-y-3">
              {tools.map((tool, i) => (
                <li key={i} className="rounded-lg bg-foam p-3">
                  <JsonView value={tool} />
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-basalt">이 노드에서 호출한 Tool이 없습니다.</p>
          ))}
      </TabPanel>
    </section>
  );
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-basalt">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function Block({ title, value }: { title: string; value: unknown }) {
  return (
    <div>
      <h4 className="mb-1.5 font-bold">{title}</h4>
      <div className="rounded-lg bg-foam p-3">
        <JsonView value={value} />
      </div>
    </div>
  );
}
