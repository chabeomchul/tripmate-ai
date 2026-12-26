"use client";
import { Fragment, useState, type FormEvent } from "react";
import { LoaderCircle, RefreshCw, Search } from "lucide-react";
import type { Category, Hit, SearchResult, Trip } from "@/types";
import { errorMessage, postJson } from "@/hooks/api";
import { localWaitHint } from "@/components/lib/ai-mode";
import { cn } from "@/components/lib/cn";
import { categoryLabels, durationLabel } from "@/components/lib/format";
import { llmPlanned, withSession } from "@/components/lib/workflow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Segmented } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { useTripStore } from "@/stores/trip-store";
import { IndexButton } from "./index-button";
import { JsonView } from "./json-view";
import { CategorySelect } from "./knowledge-browser";

type Outcome = { result: SearchResult; elapsedMs: number };
type Source = "lab" | "trip";

export function RagLab() {
  const trip = useTripStore((s) => s.trip);
  const configured = useTripStore((s) => s.config?.configured);
  const embedding = useTripStore((s) => s.config?.embeddingProvider);
  const mockSearch = embedding === "mock";
  const local = embedding === "local";
  const loadConfig = useTripStore((s) => s.loadConfig);
  const [query, setQuery] = useState("비 오는 날 아이와 가기 좋은 실내 체험");
  const [topK, setTopK] = useState(10);
  const [threshold, setThreshold] = useState(0);
  const [category, setCategory] = useState<Category | "">("");
  const [indoorOnly, setIndoorOnly] = useState(false);
  const [rainOnly, setRainOnly] = useState(false);
  const [preferFree, setPreferFree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [source, setSource] = useState<Source>("lab");

  async function run() {
    if (!query.trim() || busy) return;
    setBusy(true);
    setError(null);
    setSource("lab");
    const started = performance.now();
    try {
      const result = await withSession(
        () =>
          postJson<SearchResult>("search", {
            query: query.trim(),
            topK,
            threshold,
            indoorOnly,
            rainOnly,
            preferFree,
            ...(category && { category }),
          }),
        loadConfig,
      );
      setOutcome({ result, elapsedMs: performance.now() - started });
    } catch (e) {
      setOutcome(null);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const shown = source === "trip" && trip ? trip.search : outcome?.result;
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <form
        aria-label="검색 조건"
        className="space-y-5 rounded-2xl border bg-foam p-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void run();
        }}
      >
        <Field id="lab-query" label="검색어">
          <textarea
            id="lab-query"
            rows={3}
            maxLength={500}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-lg border bg-white px-3 py-2.5 text-[15px]"
          />
        </Field>
        <Range
          id="lab-topk"
          label="Top K"
          value={topK}
          min={1}
          max={50}
          step={1}
          onChange={setTopK}
          hint="최종으로 남길 장소 수"
        />
        <Range
          id="lab-threshold"
          label="유사도 임계값"
          value={threshold}
          min={-1}
          max={1}
          step={0.05}
          onChange={setThreshold}
          hint={`이 값보다 낮은 장소는 최종 결과에서 뺍니다. 유사도 범위는 모델마다 다르니 결과의 숫자를 보고 정하세요.${local ? " 로컬 모델은 0.7~0.9에 몰릴 수 있습니다." : ""}`}
        />
        <Field id="lab-category" label="카테고리">
          <CategorySelect
            id="lab-category"
            value={category}
            onChange={setCategory}
          />
        </Field>
        <div>
          <Checkbox checked={indoorOnly} onChange={setIndoorOnly}>
            실내만
          </Checkbox>
          <Checkbox checked={rainOnly} onChange={setRainOnly}>
            우천 가능만
          </Checkbox>
          <Checkbox checked={preferFree} onChange={setPreferFree}>
            무료 장소 우대
          </Checkbox>
        </div>
        <Button
          type="submit"
          className="w-full"
          disabled={busy || !configured || !query.trim()}
        >
          {busy ? <LoaderCircle className="animate-spin" /> : <Search />}
          {busy ? "검색하는 중" : "검색 실행"}
        </Button>
        <p role="status" className="text-sm text-basalt empty:hidden">
          {busy && local && localWaitHint}
        </p>
      </form>

      <div className="min-w-0 space-y-6">
        {mockSearch && (
          <Notice tone="warning" title="검색은 Mock 임베딩을 씁니다">
            유사도는 정해진 규칙으로 계산한 값이라 실제 임베딩 모델의 검색
            품질과 다릅니다.
          </Notice>
        )}
        {local && (
          <Notice title="검색은 로컬 임베딩을 씁니다">
            서버 PC의 모델이 유사도를 계산하므로 검색어와 장소 자료를 외부로
            보내지 않고 키도 필요 없습니다.
          </Notice>
        )}
        <IndexButton />
        {error && (
          <Notice
            tone="error"
            title="검색하지 못했습니다"
            action={
              <Button variant="outline" size="sm" onClick={() => void run()}>
                <RefreshCw />
                다시 시도
              </Button>
            }
          >
            {error}
          </Notice>
        )}
        {trip && (
          <Segmented<Source>
            name="lab-source"
            legend="살펴볼 검색"
            options={[
              { value: "lab", label: "실험실 검색" },
              { value: "trip", label: "현재 일정의 검색" },
            ]}
            value={source}
            onChange={setSource}
            className="max-w-md"
          />
        )}
        {shown ? (
          <SearchReport
            result={shown}
            elapsedMs={source === "lab" ? outcome?.elapsedMs : undefined}
            trip={trip}
            fromTrip={source === "trip"}
            mockSearch={mockSearch}
          />
        ) : (
          !error && (
            <p className="py-10 text-basalt">
              검색을 실행하면 원문 검색 결과와 최종 결과를 나란히 비교할 수
              있습니다.
            </p>
          )
        )}
      </div>
    </div>
  );
}

type RangeProps = {
  id: string;
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
};
function Range({ id, label, hint, value, onChange, ...range }: RangeProps) {
  return (
    <div>
      <div className="flex justify-between text-sm font-semibold">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id} className="tabular-nums">
          {value}
        </output>
      </div>
      <input
        id={id}
        type="range"
        className="mt-1 h-8 w-full accent-lagoon"
        value={value}
        aria-describedby={`${id}-hint`}
        onChange={(e) => onChange(Number(e.target.value))}
        {...range}
      />
      <p id={`${id}-hint`} className="text-sm text-basalt">
        {hint}
      </p>
    </div>
  );
}

type ReportProps = {
  result: SearchResult;
  elapsedMs?: number;
  trip: Trip | null;
  fromTrip: boolean;
  mockSearch: boolean;
};
function SearchReport({
  result,
  elapsedMs,
  trip,
  fromTrip,
  mockSearch,
}: ReportProps) {
  const [view, setView] = useState<"raw" | "hits">("hits");
  const context = new Set(trip?.context.map((p) => p.id));
  const used = new Set(
    trip?.itinerary.flatMap((d) => d.visits.map((v) => v.place.id)),
  );
  if (trip?.hotel) used.add(trip.hotel.id);
  const expanded = result.queries.filter((q) => q !== result.query);
  // 일정의 search는 그래프가 여러 검색을 합친 값이라 query를 원문으로 보여 주지 않는다.
  const total = fromTrip ? " (누적)" : "";
  const sentToLlm = !!trip && llmPlanned(trip);
  const contextLabel = sentToLlm ? "LLM에 전달" : "계획 후보(context)";
  return (
    <div className="space-y-8">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 xl:grid-cols-5">
        <Stat label="원문 검색 (raw)" value={`${result.raw.length}건`} />
        <Stat label="최종 결과 (hits)" value={`${result.hits.length}건`} />
        <Stat
          label={"캐시 재사용" + total}
          value={mockSearch ? "사용 안 함" : `${result.cacheHits}건`}
        />
        <Stat
          label={"새 임베딩" + total}
          value={mockSearch ? "사용 안 함" : `${result.embedded}건`}
        />
        <Stat
          label={elapsedMs === undefined ? "임베딩 모델" : "응답 시간"}
          value={
            elapsedMs === undefined ? result.model : durationLabel(elapsedMs)
          }
        />
      </dl>

      <section>
        <h3 className="font-bold">
          {fromTrip ? "여러 검색을 합친 결과" : "검색에 쓴 질의"}
        </h3>
        {fromTrip ? (
          <ul className="mt-2 space-y-1 rounded-xl bg-foam p-4 text-[15px]">
            {result.queries.length ? (
              result.queries.map((q) => <li key={q}>{q}</li>)
            ) : (
              <li>실행한 질의 기록이 없습니다.</li>
            )}
          </ul>
        ) : (
          <dl className="mt-2 space-y-2 rounded-xl bg-foam p-4 text-[15px]">
            <div>
              <dt className="text-sm text-basalt">원문</dt>
              <dd className="font-semibold">{result.query}</dd>
            </div>
            <div>
              <dt className="text-sm text-basalt">확장 질의</dt>
              {expanded.length ? (
                expanded.map((q) => <dd key={q}>{q}</dd>)
              ) : (
                <dd>확장하지 않았습니다.</dd>
              )}
            </div>
          </dl>
        )}
      </section>

      <section>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h3 className="font-bold">검색 결과 비교</h3>
          <Segmented
            name="lab-view"
            legend="결과 단계"
            options={[
              { value: "raw", label: "원문 검색 (raw)" },
              { value: "hits", label: "최종 결과 (hits)" },
            ]}
            value={view}
            onChange={setView}
            className="w-full sm:w-80 [&_legend]:sr-only"
          />
        </div>
        <p className="mt-2 text-sm text-basalt">
          {view === "raw" && fromTrip
            ? "각 검색의 원문 질의로 찾은 결과를 합친 것입니다. 필터와 재정렬을 적용하기 전입니다."
            : view === "raw"
              ? "원문 질의만으로 찾은 벡터 검색 결과입니다. 필터와 재정렬을 적용하기 전입니다."
              : "질의 확장, 필터, 임계값과 재정렬을 적용한 결과입니다. 최종 점수는 유사도에 조건별 가산점을 더한 값이라 1을 넘을 수 있습니다."}
        </p>
        <HitTable
          result={result}
          view={view}
          context={context}
          used={used}
          hasTrip={!!trip}
          contextLabel={contextLabel}
        />
      </section>

      <IdComparison
        result={result}
        trip={trip}
        context={context}
        used={used}
        fromTrip={fromTrip}
        sentToLlm={sentToLlm}
      />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-basalt">{label}</dt>
      <dd className="font-bold wrap-anywhere tabular-nums">{value}</dd>
    </div>
  );
}

type TableProps = {
  result: SearchResult;
  view: "raw" | "hits";
  context: Set<string>;
  used: Set<string>;
  hasTrip: boolean;
  contextLabel: string;
};
function HitTable({
  result,
  view,
  context,
  used,
  hasTrip,
  contextLabel,
}: TableProps) {
  const [opened, setOpened] = useState<string | null>(null);
  const rows = result[view];
  const other = view === "raw" ? result.hits : result.raw;
  // 두 막대의 길이를 비교할 수 있도록 같은 최댓값을 기준으로 그린다.
  const max = Math.max(1, ...rows.flatMap((h) => [h.similarity, h.score]));
  if (!rows.length)
    return (
      <p className="mt-3 rounded-xl border px-4 py-8 text-center text-basalt">
        조건에 맞는 장소가 없습니다. 임계값을 낮추거나 필터를 줄여 보세요.
      </p>
    );
  return (
    <div
      className="mt-3 max-h-[42rem] overflow-auto rounded-xl border"
      tabIndex={0}
      role="region"
      aria-label="검색 결과 표"
    >
      <table className="w-full min-w-2xl text-sm">
        <thead className="sticky top-0 z-10 bg-foam text-left">
          <tr>
            <th
              scope="col"
              className="w-16 px-4 py-3 font-semibold whitespace-nowrap"
            >
              순위
            </th>
            <th scope="col" className="px-2 font-semibold">
              장소
            </th>
            <th scope="col" className="w-32 px-2 font-semibold">
              유사도
            </th>
            <th scope="col" className="w-32 px-2 font-semibold">
              최종 점수
            </th>
            <th scope="col" className="w-28 px-2 font-semibold">
              {view === "raw" ? "최종 순위" : "원문 순위"}
            </th>
            <th scope="col" className="w-36 px-4 font-semibold">
              현재 일정
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((h, i) => {
            const id = h.place.id;
            const open = opened === id;
            const rank = other.findIndex((x) => x.place.id === id);
            // raw의 score는 재정렬 전 값이라 최종 결과에 있을 때만 점수를 보여 준다.
            const scored: Hit | undefined = view === "hits" ? h : other[rank];
            return (
              <Fragment key={`${id}-${i}`}>
                <tr className="align-top">
                  <td className="px-4 py-3 font-bold tabular-nums">{i + 1}</td>
                  <th scope="row" className="px-2 py-2 text-left">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setOpened(open ? null : id)}
                      className="min-h-8 text-left font-semibold text-sea underline-offset-4 hover:underline"
                    >
                      {h.place.name}
                    </button>
                    <span className="block font-normal text-basalt">
                      {id}, {categoryLabels[h.place.category]}
                    </span>
                  </th>
                  <td className="px-2 py-3">
                    <ScoreBar value={h.similarity} max={max} tone="bg-sea" />
                  </td>
                  <td className="px-2 py-3">
                    {scored ? (
                      <ScoreBar
                        value={scored.score}
                        max={max}
                        tone="bg-lagoon"
                      />
                    ) : (
                      <span className="text-basalt">제외됨</span>
                    )}
                  </td>
                  <td className="px-2 py-3 tabular-nums">
                    {rank >= 0 ? (
                      `${rank + 1}위`
                    ) : (
                      <span className="text-basalt">
                        {view === "raw" ? "최종에서 빠짐" : "원문에 없음"}
                      </span>
                    )}
                  </td>
                  <td className="space-y-1 px-4 py-3">
                    {context.has(id) && (
                      <Badge tone="sea">{contextLabel}</Badge>
                    )}{" "}
                    {used.has(id) && <Badge tone="lagoon">일정에 사용</Badge>}
                    {!context.has(id) && !used.has(id) && (
                      <span className="text-basalt">
                        {hasTrip ? "쓰지 않음" : "일정 없음"}
                      </span>
                    )}
                  </td>
                </tr>
                {open && (
                  <tr>
                    <td colSpan={6} className="bg-foam px-4 py-4">
                      <div className="grid gap-5 md:grid-cols-2">
                        <div>
                          <h4 className="font-bold">임베딩한 원문</h4>
                          <p className="mt-1 whitespace-pre-line">{h.text}</p>
                        </div>
                        <div>
                          <h4 className="mb-1 font-bold">메타데이터</h4>
                          <JsonView value={h.place} />
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ScoreBar({
  value,
  max,
  tone,
}: {
  value: number;
  max: number;
  tone: string;
}) {
  const width = `${Math.max(0, Math.min(100, (value / max) * 100))}%`;
  return (
    <span className="block">
      <span className="font-semibold tabular-nums">{value.toFixed(3)}</span>
      <span className="mt-1 block h-1.5 rounded-full bg-line/60" aria-hidden>
        <span
          className={cn("block h-full rounded-full", tone)}
          style={{ width }}
        />
      </span>
    </span>
  );
}

type CompareProps = Omit<ReportProps, "mockSearch" | "elapsedMs"> & {
  context: Set<string>;
  used: Set<string>;
  sentToLlm: boolean;
};
/** 검색 결과 → 계획 후보(context) → 실제 일정으로 좁혀지는 과정을 ID로 확인한다. */
function IdComparison({
  result,
  trip,
  context,
  used,
  fromTrip,
  sentToLlm,
}: CompareProps) {
  const candidates = sentToLlm ? "LLM에 전달한 context" : "계획 후보(context)";
  const heading = sentToLlm
    ? "LLM 전달 ID와 사용 ID 비교"
    : "계획 후보 ID와 사용 ID 비교";
  if (!trip)
    return (
      <section>
        <h3 className="font-bold">{heading}</h3>
        <p className="mt-2 text-basalt">
          일정을 만들면 계획 후보 장소와 실제로 쓴 장소를 여기서 비교합니다.
        </p>
      </section>
    );
  const names = new Map(
    [
      ...result.raw.map((h) => h.place),
      ...result.hits.map((h) => h.place),
      ...trip.context,
    ].map((p) => [p.id, p.name]),
  );
  trip.itinerary.forEach((d) =>
    d.visits.forEach((v) => names.set(v.place.id, v.place.name)),
  );
  if (trip.hotel) names.set(trip.hotel.id, trip.hotel.name);
  const hits = new Set(result.hits.map((h) => h.place.id));
  const outside = [...used].filter((id) => !context.has(id));
  const columns = [
    { title: "최종 검색 결과", ids: [...hits] },
    { title: candidates, ids: [...context] },
    { title: "일정에 사용", ids: [...used] },
  ];
  return (
    <section>
      <h3 className="font-bold">{heading}</h3>
      {!fromTrip && (
        <p className="mt-1 text-sm text-basalt">
          왼쪽은 실험실 검색, 나머지는 현재 일정의 값입니다. 같은 실행끼리
          비교하려면 위에서 ‘현재 일정의 검색’을 고르세요.
        </p>
      )}
      <div className="mt-3 grid gap-4 md:grid-cols-3">
        {columns.map((c) => (
          <div key={c.title} className="rounded-xl border p-4">
            <h4 className="text-sm font-semibold">
              {c.title}{" "}
              <span className="text-basalt tabular-nums">{c.ids.length}개</span>
            </h4>
            <ul className="mt-2 flex max-h-64 flex-wrap gap-1.5 overflow-y-auto">
              {c.ids.map((id) => (
                <li key={id}>
                  <span title={names.get(id)} className="block">
                    <Badge
                      tone={
                        used.has(id)
                          ? "lagoon"
                          : context.has(id)
                            ? "sea"
                            : "neutral"
                      }
                    >
                      {id}
                      <span className="sr-only"> {names.get(id)}</span>
                    </Badge>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p
        className={cn(
          "mt-3 text-[15px]",
          outside.length ? "font-semibold text-danger" : "text-basalt",
        )}
      >
        {outside.length
          ? `context에 없는 장소가 일정에 있습니다: ${outside.join(", ")}`
          : `일정에 쓴 장소가 모두 ${candidates} 안에 있습니다.`}
      </p>
    </section>
  );
}
