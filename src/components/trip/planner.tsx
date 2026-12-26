"use client";
import { useEffect, useRef } from "react";
import { Notice } from "@/components/ui/notice";
import { useTripStore } from "@/stores/trip-store";
import { Hero } from "./hero";
import { RunProgress } from "./run-progress";
import { TripForm } from "./trip-form";
import { TripResult } from "./trip-result";

export function Planner() {
  const trip = useTripStore((s) => s.trip);
  const status = useTripStore((s) => s.run.status);
  const path = useTripStore((s) => s.run.request?.path);
  const openError = useTripStore((s) => s.openError);
  const deleted = useTripStore((s) => s.tripDeleted);
  const progress = useRef<HTMLDivElement>(null);
  const previous = useRef(status);

  // 새 일정을 요청한 순간에만 진행 상황으로 이동한다. 채팅 수정 중에는 보던 위치를 지킨다.
  useEffect(() => {
    const started = status === "streaming" && previous.current !== "streaming";
    previous.current = status;
    if (started && path === "travel/generate")
      progress.current?.scrollIntoView({ block: "start" });
  }, [status, path]);

  return (
    <>
      <Hero />
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <TripForm />
        {openError && (
          <Notice
            tone="error"
            className="mt-6"
            title="지난 일정을 열지 못했습니다"
          >
            {openError}
          </Notice>
        )}
        {deleted && !trip && status !== "streaming" && (
          <Notice className="mt-6" title="보고 있던 일정을 삭제했습니다">
            위의 여행 조건은 그대로 남아 있어 새 일정을 다시 만들 수 있습니다.
          </Notice>
        )}
        <div ref={progress}>
          <RunProgress />
        </div>
        {trip && <TripResult key={trip.threadId} trip={trip} />}
      </div>
    </>
  );
}
