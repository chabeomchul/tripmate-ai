"use client";
import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { days, type Trip } from "@/types";
import { dateLabel, peopleLabel, won } from "@/components/lib/format";
import { describeMode } from "@/components/lib/ai-mode";
import { tripToMarkdown } from "@/components/lib/markdown";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { restoredReasons } from "@/components/lib/trip-text";
import { useTripStore } from "@/stores/trip-store";
import { BudgetPanel } from "./budget-panel";
import { ChatPanel } from "./chat-panel";
import { ComparePanel } from "./compare-panel";
import { EvidencePanel } from "./evidence-panel";
import { RunStatusBar } from "./run-status-bar";
import { Timeline } from "./timeline";

const tabs = [
  { value: "plan", label: "날짜별 일정" },
  { value: "cost", label: "비용" },
  { value: "compare", label: "수정 전후" },
  { value: "evidence", label: "검색 근거" },
] as const;
type Tab = (typeof tabs)[number]["value"];

export function TripResult({ trip }: { trip: Trip }) {
  const [tab, setTab] = useState<Tab>("plan");
  const config = useTripStore((s) => s.config);
  const { preferences: p, budgetSummary: b } = trip;
  const visits = trip.itinerary.reduce((sum, d) => sum + d.visits.length, 0);

  function download() {
    const url = URL.createObjectURL(
      new Blob(
        [tripToMarkdown(trip, config ? describeMode(config) : undefined)],
        {
          type: "text/markdown;charset=utf-8",
        },
      ),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `제주여행_${p.startDate}_${p.endDate}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section aria-labelledby="result-title" className="mt-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="result-title" className="text-3xl font-extrabold sm:text-4xl">
            제주 {days(p)}일 일정
          </h2>
          <p className="mt-1.5 text-basalt">
            {dateLabel(p.startDate)}
            {p.endDate !== p.startDate &&
              `부터 ${dateLabel(p.endDate)}까지`}, {peopleLabel(p)},{" "}
            {p.transportation}
          </p>
        </div>
        <Button variant="outline" onClick={download}>
          <Download />
          Markdown 다운로드
        </Button>
      </div>

      <ResultNotice trip={trip} />

      <dl className="mt-6 grid grid-cols-2 gap-y-5 rounded-2xl bg-shallow p-5 sm:p-7 lg:grid-cols-4">
        <Summary label="예상 비용" value={won(b.total)} />
        <Summary
          label={b.remaining < 0 ? "예산 초과" : "남은 예산"}
          value={won(Math.abs(b.remaining))}
          alert={b.remaining < 0}
        />
        <Summary label="방문 장소" value={`${visits}곳`} />
        <Summary
          label="숙소"
          value={
            p.hotelBooked
              ? p.accommodation || "예약 완료"
              : (trip.hotel?.name ??
                (days(p) === 1 ? "당일 여행" : "정하지 못함"))
          }
        />
      </dl>

      <div className="mt-8 grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0">
          <Tabs
            id="result"
            label="일정 결과"
            tabs={tabs}
            value={tab}
            onChange={setTab}
          />
          <TabPanel id="result" value={tab} className="pt-6">
            {tab === "plan" && <Timeline trip={trip} />}
            {tab === "cost" && <BudgetPanel trip={trip} />}
            {tab === "compare" && <ComparePanel trip={trip} />}
            {tab === "evidence" && <EvidencePanel trip={trip} />}
          </TabPanel>
        </div>
        <ChatPanel onCompare={() => setTab("compare")} />
      </div>
      <RunStatusBar />
    </section>
  );
}

/** 거절된 변경의 사유와, 지금 보이는 일정 자체의 문제를 구분해 알린다. */
function ResultNotice({ trip }: { trip: Trip }) {
  const path = useTripStore((s) => s.run.request?.path);
  const box = useRef<HTMLDivElement>(null);
  const { restored, runId } = trip;

  // 장소 버튼은 알림에서 멀리 떨어져 있어, 거절되면 알림으로 데려간다.
  // 채팅에서는 대화 안에 같은 답이 보이므로 읽던 자리를 지킨다.
  useEffect(() => {
    if (restored && path === "travel/revise")
      box.current?.scrollIntoView({ block: "center" });
  }, [restored, runId, path]);

  return (
    <div ref={box} role="status">
      {restored ? (
        <Notice
          tone="warning"
          className="mt-6"
          title="변경을 적용하지 않았습니다"
        >
          <p>이전 일정을 그대로 유지했습니다. 적용하지 못한 이유:</p>
          <ul className="mt-1 list-disc pl-5">
            {restoredReasons(trip).map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </Notice>
      ) : (
        !trip.isValid && (
          <Notice
            tone="warning"
            className="mt-6"
            title="아직 맞추지 못한 조건이 있습니다"
          >
            <ul className="mt-1 list-disc pl-5">
              {trip.validationErrors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
            <p className="mt-1.5">
              예산이나 시간을 조정해 다시 만들거나, 채팅으로 바꿀 점을 알려
              주세요.
            </p>
          </Notice>
        )
      )}
    </div>
  );
}

function Summary({
  label,
  value,
  alert,
}: {
  label: string;
  value: string;
  alert?: boolean;
}) {
  return (
    <div className="min-w-0 pr-3">
      <dt className="text-sm text-basalt">{label}</dt>
      <dd
        className={`mt-0.5 text-lg leading-snug font-bold sm:text-xl ${alert ? "text-danger" : ""}`}
      >
        {value}
      </dd>
    </div>
  );
}
