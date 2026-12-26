"use client";
import { useState } from "react";
import {
  BedDouble,
  Coffee,
  Flag,
  Lock,
  LockOpen,
  MapPin,
  Mountain,
  RefreshCw,
  Trash2,
  Umbrella,
  Utensils,
  Waves,
  type LucideIcon,
} from "lucide-react";
import type { Category, Trip, Visit } from "@/types";
import { cn } from "@/components/lib/cn";
import {
  categoryLabels,
  dateLabel,
  minutesLabel,
  won,
} from "@/components/lib/format";
import { estimateMark, usedPlaces } from "@/components/lib/place-info";
import {
  dayStartTime,
  spareLabel,
  spareTimes,
} from "@/components/lib/spare-time";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { useTripStore } from "@/stores/trip-store";
import { PlaceDetails } from "./place-details";

const categoryIcons: Record<Category, LucideIcon> = {
  attraction: Mountain,
  restaurant: Utensils,
  cafe: Coffee,
  activity: Waves,
  indoor: Umbrella,
  hotel: BedDouble,
};

export function Timeline({ trip }: { trip: Trip }) {
  const [selected, setSelected] = useState("1");
  const { itinerary, preferences: p, hotel } = trip;
  const day = itinerary.find((d) => String(d.day) === selected) ?? itinerary[0];
  if (!day)
    return (
      <p className="py-8 text-basalt">
        만들어진 일정이 없습니다. 조건을 바꿔 다시 만들어 보세요.
      </p>
    );
  const first = day.day === 1;
  const last = day.day === itinerary.length;
  // 서버의 시간표 계산과 같은 기준: 첫날과 마지막 날만 지정 장소, 나머지는 숙소.
  const base = hotel?.name ?? p.startLocation;
  const from = first ? p.startLocation : base;
  const to = last ? p.endLocation : base;
  const spare = spareTimes(day, p);
  const places = usedPlaces(trip);

  return (
    <>
      <Tabs
        id="day"
        label="여행 날짜"
        variant="pill"
        tabs={itinerary.map((d) => ({
          value: String(d.day),
          label: `${d.day}일차`,
        }))}
        value={String(day.day)}
        onChange={setSelected}
        className="-mx-1"
      />
      <TabPanel id="day" value={String(day.day)}>
        <h3 className="mt-5 text-xl font-bold">{dateLabel(day.date)}</h3>
        <ol className="mt-4">
          <Endpoint time={dayStartTime(day, p)} name={`${from}에서 출발`} />
          {day.visits.map((v, i) => (
            <VisitItem
              key={v.place.id}
              visit={v}
              spare={spare.visits[i]}
              locked={trip.lockedPlaceIds.includes(v.place.id)}
              mode={p.transportation}
            />
          ))}
          <Travel
            minutes={day.endTravelMinutes}
            spare={spare.end}
            mode={p.transportation}
          />
          <Endpoint time={day.endArrival} name={`${to} 도착`} end />
        </ol>
      </TabPanel>
      <p className="mt-6 border-t pt-4 text-sm text-basalt">
        이동 시간은 직선거리와 수단별 평균 속도로 계산한 추정치라 실제 경로와
        다릅니다.
        {places.some((v) => v.isSample) &&
          " ‘샘플’ 표시가 있는 장소의 가격과 영업시간은 교육용 데이터이니 방문 전에 확인하세요."}
        {places.some((v) => v.estimated?.length) &&
          " ‘추정’은 공식 자료에 없어 분류별 기준으로 정한 값입니다."}
        {places.some((v) => !v.isSample) &&
          " 공식 자료도 바뀔 수 있으니 방문 전에 확인하세요."}
      </p>
    </>
  );
}

const row =
  "relative grid grid-cols-[3.25rem_1.75rem_minmax(0,1fr)] gap-x-2 sm:gap-x-3";

function Endpoint({
  time,
  name,
  end,
}: {
  time: string;
  name: string;
  end?: boolean;
}) {
  return (
    <li className={row}>
      <span className="pt-0.5 text-right text-[15px] font-bold tabular-nums">
        {time}
      </span>
      <span className="relative flex justify-center">
        {!end && <span className="absolute top-3 bottom-0 w-0.5 bg-line" />}
        {end ? (
          <Flag
            className="relative mt-1 size-5 bg-white text-sea"
            aria-hidden
          />
        ) : (
          <MapPin
            className="relative mt-1 size-5 bg-white text-sea"
            aria-hidden
          />
        )}
      </span>
      <span className="pt-0.5 pb-2 font-semibold">{name}</span>
    </li>
  );
}

type TravelProps = { minutes: number; spare: number; mode: string };
function Travel({ minutes, spare, mode }: TravelProps) {
  const label = spareLabel(spare);
  return (
    <li className={row}>
      <span />
      <span className="flex justify-center">
        <span className="w-0 border-l-2 border-dashed border-lagoon/50" />
      </span>
      <span className="py-3 text-sm text-basalt">
        {mode} 약 {minutesLabel(minutes)} (추정)
        {label && (
          <span className="mt-0.5 block font-semibold text-ink">{label}</span>
        )}
      </span>
    </li>
  );
}

type VisitProps = {
  visit: Visit;
  spare: number;
  locked: boolean;
  mode: string;
};
function VisitItem({ visit, spare, locked, mode }: VisitProps) {
  const revise = useTripStore((s) => s.revise);
  const busy = useTripStore((s) => s.run.status === "streaming");
  const { place } = visit;
  const Icon = categoryIcons[place.category];
  const lockHint = locked
    ? "고정을 해제하면 바꾸거나 삭제할 수 있습니다"
    : undefined;
  return (
    <>
      <Travel minutes={visit.travelMinutes} spare={spare} mode={mode} />
      <li className={row}>
        <span className="pt-3.5 text-right tabular-nums">
          <span className="block text-[15px] font-bold">{visit.arrival}</span>
          <span className="block text-sm text-basalt">{visit.departure}</span>
        </span>
        <span className="relative flex justify-center">
          <span className="absolute inset-y-0 w-0.5 bg-line" />
          <span
            className={cn(
              "relative mt-3 grid size-7 place-items-center rounded-full text-white ring-4 ring-white",
              locked ? "bg-tewak-deep" : "bg-lagoon",
            )}
          >
            {locked ? (
              <Lock className="size-3.5" aria-hidden />
            ) : (
              <Icon className="size-3.5" aria-hidden />
            )}
          </span>
        </span>
        <article className="rounded-xl border p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <h4 className="mr-1 text-lg leading-snug font-bold">
              {place.name}
            </h4>
            <Badge tone="lagoon">{categoryLabels[place.category]}</Badge>
            {locked && <Badge tone="tewak">고정됨</Badge>}
            {place.isSample && <Badge>샘플</Badge>}
          </div>
          <p className="mt-1 text-sm text-basalt">
            {place.region}, 운영 {place.openTime}~{place.closeTime}
            {estimateMark(place, "hours")}, 머무는 시간{" "}
            {minutesLabel(place.durationMinutes)}
            {estimateMark(place, "duration")}
          </p>
          <PlaceDetails place={place} />
          <p className="mt-2.5 text-[15px]">{visit.reason}</p>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold tabular-nums">
              {visit.cost ? won(visit.cost) : "무료"}
              <span className="text-sm font-normal text-basalt">
                {estimateMark(place, "price")}
              </span>
            </span>
            <div className="-mr-2 flex flex-wrap">
              <Button
                variant="ghost"
                size="sm"
                className="px-2.5"
                disabled={busy}
                onClick={() =>
                  void revise(locked ? "unlock" : "lock", { place })
                }
              >
                {locked ? <LockOpen /> : <Lock />}
                {locked ? "고정 해제" : "고정"}
                <span className="sr-only">: {place.name}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="px-2.5"
                disabled={busy || locked}
                title={lockHint}
                onClick={() => void revise("replace", { place })}
              >
                <RefreshCw />
                대체
                <span className="sr-only">: {place.name}</span>
              </Button>
              <Button
                variant="danger"
                size="sm"
                className="px-2.5"
                disabled={busy || locked}
                title={lockHint}
                onClick={() => void revise("delete", { place })}
              >
                <Trash2 />
                삭제
                <span className="sr-only">: {place.name}</span>
              </Button>
            </div>
          </div>
        </article>
      </li>
    </>
  );
}
