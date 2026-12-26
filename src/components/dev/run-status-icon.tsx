"use client";
import { CircleQuestionMark } from "lucide-react";
import { stoppedLabel, type NodeStatus } from "@/components/lib/workflow";
import { StatusIcon } from "@/components/trip/run-progress";

/** 결과를 받지 못한 노드는 회전하지 않는 별도 아이콘으로 그린다. */
export function RunStatusIcon({ status }: { status?: NodeStatus }) {
  if (status === "stopped")
    return (
      <CircleQuestionMark
        className="size-5 shrink-0 text-basalt"
        role="img"
        aria-label={stoppedLabel}
      />
    );
  return <StatusIcon status={status} />;
}
