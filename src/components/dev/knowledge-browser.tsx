"use client";
import { Fragment, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { categories, type Category, type Place } from "@/types";
import { cn } from "@/components/lib/cn";
import {
  categoryLabels,
  minutesLabel,
  pricingLabels,
  won,
} from "@/components/lib/format";
import { estimateMark } from "@/components/lib/place-info";
import { Button } from "@/components/ui/button";
import { Checkbox, controlClass, Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { useTripStore } from "@/stores/trip-store";
import { IndexButton } from "./index-button";
import { JsonView } from "./json-view";

const priceLabel = (p: Place) =>
  p.pricingType === "FREE"
    ? "무료"
    : p.pricingType === "PER_PERSON"
      ? `성인 ${won(p.adultPrice)}, 어린이 ${won(p.childPrice)}`
      : `${pricingLabels[p.pricingType]} ${won(p.basePrice)}`;

export function KnowledgeBrowser() {
  const places = useTripStore((s) => s.places);
  const error = useTripStore((s) => s.placesError);
  const load = useTripStore((s) => s.loadPlaces);
  const [text, setText] = useState("");
  const [category, setCategory] = useState<Category | "">("");
  const [indoor, setIndoor] = useState(false);
  const [rain, setRain] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => {
    void load();
  }, [load]);

  const needle = text.trim().toLowerCase();
  const rows = places.filter(
    (p) =>
      (!category || p.category === category) &&
      (!indoor || p.indoor) &&
      (!rain || p.rainAvailable) &&
      [p.id, p.name, p.region, p.description, ...p.tags]
        .join(" ")
        .toLowerCase()
        .includes(needle),
  );
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-xl font-bold">
          장소 {places.length}곳 중 {rows.length}곳
        </h2>
        <IndexButton />
      </div>
      {error && (
        <Notice
          tone="error"
          title="장소 데이터를 불러오지 못했습니다"
          action={
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw />
              다시 불러오기
            </Button>
          }
        >
          {error}
        </Notice>
      )}
      <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_12rem_auto_auto]">
        <Field id="data-text" label="이름, 지역, 태그로 찾기">
          <Input
            id="data-text"
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        <Field id="data-category" label="카테고리">
          <CategorySelect
            id="data-category"
            value={category}
            onChange={setCategory}
          />
        </Field>
        <Checkbox checked={indoor} onChange={setIndoor}>
          실내만
        </Checkbox>
        <Checkbox checked={rain} onChange={setRain}>
          우천 가능만
        </Checkbox>
      </div>
      <div
        className="overflow-x-auto rounded-xl border"
        tabIndex={0}
        role="region"
        aria-label="장소 데이터 표"
      >
        <table className="w-full min-w-3xl text-sm">
          <thead className="bg-foam text-left">
            <tr>
              {[
                "장소",
                "카테고리",
                "지역",
                "운영 시간",
                "요금",
                "실내",
                "우천",
              ].map((h) => (
                <th key={h} scope="col" className="px-4 py-3 font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((p) => {
              const open = opened === p.id;
              return (
                <Fragment key={p.id}>
                  <tr className="hover:bg-foam">
                    <th scope="row" className="px-4 py-2 text-left">
                      <button
                        type="button"
                        aria-expanded={open}
                        className="min-h-9 text-left font-semibold text-sea underline-offset-4 hover:underline"
                        onClick={() => setOpened(open ? null : p.id)}
                      >
                        {p.name}
                      </button>
                      <span className="block font-normal text-basalt">
                        {p.id}
                      </span>
                    </th>
                    <td className="px-4">{categoryLabels[p.category]}</td>
                    <td className="px-4">{p.region}</td>
                    <td className="px-4 tabular-nums">
                      {p.openTime}~{p.closeTime}
                      {estimateMark(p, "hours")}
                      <span className="block text-basalt">
                        {minutesLabel(p.durationMinutes)}
                        {estimateMark(p, "duration")}
                      </span>
                    </td>
                    <td className="px-4 tabular-nums">
                      {priceLabel(p)}
                      {estimateMark(p, "price")}
                    </td>
                    <td className="px-4">
                      {p.indoor ? "예" : "아니요"}
                      {estimateMark(p, "conditions")}
                    </td>
                    <td className="px-4">
                      {p.rainAvailable ? "가능" : "어려움"}
                      {estimateMark(p, "conditions")}
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={7} className="bg-foam px-4 py-4">
                        <JsonView value={p} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {!rows.length && !error && (
          <p className="px-4 py-8 text-center text-basalt">
            {places.length
              ? "조건에 맞는 장소가 없습니다."
              : "장소 데이터를 불러오는 중입니다."}
          </p>
        )}
      </div>
    </div>
  );
}

type SelectProps = {
  id: string;
  value: Category | "";
  onChange: (value: Category | "") => void;
};
export function CategorySelect({ id, value, onChange }: SelectProps) {
  return (
    <select
      id={id}
      className={cn(controlClass)}
      value={value}
      onChange={(e) =>
        onChange(categories.find((c) => c === e.target.value) ?? "")
      }
    >
      <option value="">전체</option>
      {categories.map((c) => (
        <option key={c} value={c}>
          {categoryLabels[c]}
        </option>
      ))}
    </select>
  );
}
