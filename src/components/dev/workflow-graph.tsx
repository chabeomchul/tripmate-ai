"use client";
import "@xyflow/react/dist/style.css";
import { useMemo, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useNodesState,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { nodes as nodeNames, type Log } from "@/types";
import { cn } from "@/components/lib/cn";
import { durationLabel } from "@/components/lib/format";
import {
  displayStatus,
  nodeLabel,
  roundLabel,
  stoppedLabel,
  summarizeNodes,
  type NodeState,
} from "@/components/lib/workflow";
import { useMediaQuery } from "@/hooks/use-media-query";
import { buildEdges, narrow, wide } from "./graph-layout";
import { RunStatusIcon } from "./run-status-icon";

type StepNode = Node<
  { name: string; state?: NodeState; active: boolean; failed: boolean },
  "step"
>;

const handles = [
  ["t", Position.Top],
  ["r", Position.Right],
  ["b", Position.Bottom],
  ["l", Position.Left],
] as const;

const borders = {
  running: "border-sea bg-[#e4f0fa]",
  success: "border-lagoon bg-white",
  warning: "border-tewak bg-tewak-soft",
  error: "border-danger bg-danger-soft",
  stopped: "border-dashed border-basalt bg-white",
};

function StepNodeView({ data }: NodeProps<StepNode>) {
  const { name, state, active, failed } = data;
  const status = displayStatus(state?.latest.status, failed);
  return (
    <div
      className={cn(
        "w-[200px] rounded-xl border-2 px-3.5 py-2.5 text-left",
        status ? borders[status] : "border-line bg-white",
        active && "ring-4 ring-sea/25",
      )}
    >
      {handles.map(([id, position]) => (
        <span key={id}>
          <Handle
            type="source"
            id={`s-${id}`}
            position={position}
            className="opacity-0"
            isConnectable={false}
          />
          <Handle
            type="target"
            id={`t-${id}`}
            position={position}
            className="opacity-0"
            isConnectable={false}
          />
        </span>
      ))}
      <div className="flex items-center gap-2">
        <RunStatusIcon status={status} />
        <span className="font-bold">{nodeLabel(name)}</span>
      </div>
      <p className="truncate text-xs text-basalt">{name}</p>
      <p className="text-xs tabular-nums">
        {!state
          ? "실행 기록 없음"
          : status === "stopped"
            ? stoppedLabel
            : status === "running"
              ? "실행 중"
              : durationLabel(state.totalMs)}
        {state && state.executions > 1 && `, ${state.executions}번 실행`}
        {state && state.retries > 0 && `, ${roundLabel(state.retries)}`}
      </p>
    </div>
  );
}
const nodeTypes = { step: StepNodeView };

type GraphProps = {
  logs: Log[];
  selected: string | null;
  /** 실행이 오류로 끝나 running 노드의 결과를 알 수 없는 상태 */
  failed: boolean;
  onSelect: (name: string) => void;
};
export function WorkflowGraph({
  logs,
  selected,
  failed,
  onSelect,
}: GraphProps) {
  const isNarrow = useMediaQuery("(max-width: 767px)");
  const positions = isNarrow ? narrow : wide;

  const derived = useMemo<StepNode[]>(() => {
    const states = summarizeNodes(logs);
    return nodeNames
      .filter((name) => positions[name])
      .map((name) => ({
        id: name,
        type: "step",
        position: positions[name],
        data: {
          name,
          state: states.get(name),
          active: name === selected,
          failed,
        },
        selected: name === selected,
        ariaLabel: `${nodeLabel(name)} 노드`,
      }));
  }, [logs, positions, selected, failed]);

  // React Flow가 잰 크기(measured)를 지키면서 로그에서 만든 값만 덮어쓴다.
  const [nodes, setNodes, onNodesChange] = useNodesState<StepNode>(derived);
  const [applied, setApplied] = useState(derived);
  if (applied !== derived) {
    setApplied(derived);
    setNodes((current) =>
      derived.map((node) => ({
        ...current.find((c) => c.id === node.id),
        ...node,
      })),
    );
  }

  const edges = useMemo<Edge[]>(() => {
    const running = failed
      ? undefined
      : logs.findLast((l) => l.status === "running")?.nodeName;
    return buildEdges(logs, positions).map((e) => {
      const color = e.taken ? "#0a8f86" : "#a9bfc6";
      return {
        id: `${e.source}-${e.target}`,
        source: e.source,
        target: e.target,
        sourceHandle: `s-${e.from}`,
        targetHandle: `t-${e.to}`,
        type: "smoothstep",
        animated: e.taken > 0 && e.target === running,
        label: e.taken > 1 ? `${e.taken}회` : undefined,
        style: { stroke: color, strokeWidth: e.taken ? 2.5 : 1.5 },
        markerEnd: { type: MarkerType.ArrowClosed, color },
      };
    });
  }, [logs, positions, failed]);

  return (
    <div className="h-[720px] overflow-hidden rounded-2xl border bg-foam md:h-[580px]">
      <ReactFlow
        key={isNarrow ? "narrow" : "wide"}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodeClick={(_, node) => onSelect(node.id)}
        onNodesChange={(changes) => {
          onNodesChange(changes);
          // 키보드(Tab 후 Enter, Space)로 고른 노드도 같은 상세 화면을 연다.
          for (const change of changes)
            if (
              change.type === "select" &&
              change.selected &&
              change.id !== selected
            )
              onSelect(change.id);
        }}
        nodesDraggable={false}
        nodesConnectable={false}
        zoomOnScroll={false}
        preventScrolling={false}
        minZoom={0.4}
        maxZoom={1.6}
        fitView
        fitViewOptions={{ padding: "28px" }}
      >
        <Background color="#c9dde2" gap={22} />
        {/* 세로로 긴 모바일 배치에서는 왼쪽 아래에 노드가 있어 빈 오른쪽 위에 둔다. */}
        <Controls
          showInteractive={false}
          position={isNarrow ? "top-right" : "bottom-left"}
        />
      </ReactFlow>
    </div>
  );
}
