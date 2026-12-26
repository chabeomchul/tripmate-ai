"use client";
import type { Trip } from "@/types";
import { categoryLabels } from "@/components/lib/format";
import { splitQueries } from "@/components/lib/trip-text";
import { useTripStore } from "@/stores/trip-store";
import { PlaceDetails } from "./place-details";
import { Badge } from "@/components/ui/badge";

export function EvidencePanel({ trip }: { trip: Trip }) {
  const embedding = useTripStore((s) => s.config?.embeddingProvider);
  const { hits } = trip.search;
  const queries = splitQueries(trip.search.query);
  const used = new Set(
    trip.itinerary.flatMap((d) => d.visits.map((v) => v.place.id)),
  );
  if (trip.hotel) used.add(trip.hotel.id);
  return (
    <div>
      <h3 className="text-xl font-bold">일정을 만들 때 참고한 장소 자료</h3>
      <p className="mt-1 text-basalt">
        아래 검색어 {queries.length}개로 찾은 장소를 모아 일정의 근거로
        썼습니다. 유사도는 검색어와 자료의 가까운 정도, 추천 점수는 여행
        조건까지 반영한 값입니다.
      </p>
      <ul aria-label="사용한 검색어" className="mt-3 flex flex-wrap gap-2">
        {queries.map((q) => (
          <li key={q} className="rounded-lg bg-foam px-3 py-1.5 text-sm">
            {q}
          </li>
        ))}
      </ul>
      {embedding === "local" && (
        <p className="mt-3 text-sm text-basalt">
          유사도는 서버 PC의 로컬 임베딩 모델이 계산했습니다. 모델마다 값의
          범위가 달라 대부분 0.7~0.9에 몰릴 수 있으니 순서를 함께 보세요.
        </p>
      )}
      {embedding === "mock" && (
        <p className="mt-3 text-sm text-basalt">
          지금은 Mock 검색이라 유사도가 실제 임베딩 모델의 값이 아닙니다.
        </p>
      )}
      {hits.length === 0 && (
        <p className="py-6 text-basalt">표시할 검색 근거가 없습니다.</p>
      )}
      <ul className="mt-4 divide-y border-y">
        {hits.map((h) => (
          <li key={h.place.id} className="py-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h4 className="mr-1 font-bold">{h.place.name}</h4>
              <Badge>{categoryLabels[h.place.category]}</Badge>
              {used.has(h.place.id) && <Badge tone="lagoon">일정에 사용</Badge>}
              {h.place.isSample && <Badge>샘플</Badge>}
            </div>
            <details className="mt-1.5">
              <summary className="w-fit text-[15px] text-basalt hover:text-ink">
                유사도 {h.similarity.toFixed(3)}, 추천 점수 {h.score.toFixed(3)}
                , 원문 보기
              </summary>
              <p className="mt-2 rounded-lg bg-foam p-3.5 text-sm whitespace-pre-line">
                {h.text}
              </p>
            </details>
            <p className="mt-1 text-sm text-basalt">
              {h.place.address}
              {h.place.isSample && `, 출처: ${h.place.source}`}
            </p>
            <PlaceDetails place={h.place} />
          </li>
        ))}
      </ul>
    </div>
  );
}
