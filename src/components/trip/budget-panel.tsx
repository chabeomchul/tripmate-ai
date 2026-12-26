"use client";
import {
  Bar,
  BarChart,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Trip } from "@/types";
import { costRows, won } from "@/components/lib/format";
import { estimatedCost, usedPlaces } from "@/components/lib/place-info";

export function BudgetPanel({ trip }: { trip: Trip }) {
  const { budgetSummary: b, preferences: p } = trip;
  const rows = costRows(b, p);
  const data = rows.filter((r) => !r.excluded && r.value > 0);
  const used = Math.round((b.total / p.budget) * 100);
  const over = b.remaining < 0;
  const estimated = estimatedCost(trip);
  const sample = usedPlaces(trip).some((v) => v.isSample);
  return (
    <div className="space-y-8">
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-xl font-bold">예산의 {used}%를 씁니다</h3>
          <p className="text-basalt tabular-nums">
            {won(b.total)} / {won(p.budget)}
          </p>
        </div>
        <div
          className="mt-3 h-3 overflow-hidden rounded-full bg-shallow"
          aria-hidden
        >
          <div
            className={`h-full rounded-full ${over ? "bg-danger" : "bg-lagoon"}`}
            style={{ width: `${Math.min(100, used)}%` }}
          />
        </div>
        <p
          className={`mt-2 text-[15px] ${over ? "font-semibold text-danger" : "text-basalt"}`}
        >
          {over
            ? `예산보다 ${won(-b.remaining)} 많습니다.`
            : `${won(b.remaining)} 남습니다.`}
        </p>
      </div>

      {data.length > 0 && (
        <figure>
          <figcaption className="font-bold">항목별 예상 비용</figcaption>
          <div style={{ height: data.length * 46 + 8 }} className="mt-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data}
                layout="vertical"
                margin={{ left: 0, right: 92 }}
                accessibilityLayer
              >
                <XAxis type="number" hide domain={[0, "dataMax"]} />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={84}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "#46616d", fontSize: 14 }}
                />
                <Tooltip
                  cursor={{ fill: "#f3fafa" }}
                  formatter={(value) => [
                    `${won(Number(value))} (${Math.round((Number(value) / b.total) * 100)}%)`,
                    "예상 비용",
                  ]}
                  contentStyle={{
                    borderRadius: 8,
                    borderColor: "#d3e3e7",
                    fontSize: 14,
                  }}
                  itemStyle={{ color: "#0b2f3f" }}
                />
                <Bar
                  dataKey="value"
                  fill="#0a8f86"
                  barSize={20}
                  radius={[0, 4, 4, 0]}
                  isAnimationActive={false}
                >
                  <LabelList
                    dataKey="value"
                    position="right"
                    formatter={(value) => won(Number(value))}
                    style={{ fill: "#0b2f3f", fontSize: 14, fontWeight: 600 }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </figure>
      )}

      <table className="w-full text-[15px]">
        <caption className="mb-2 text-left font-bold">비용 내역</caption>
        <tbody className="divide-y border-y">
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="py-2.5 text-left font-normal">
                {r.label}
                {r.excluded && (
                  <span className="ml-2 text-sm text-basalt">
                    총액에서 제외
                  </span>
                )}
              </th>
              <td className="text-right tabular-nums">{won(r.value)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <Total label="총 예상 비용" value={b.total} strong />
          {b.gross !== b.total && (
            <Total label="제외 항목까지 더한 금액" value={b.gross} />
          )}
          <Total label="이미 결제한 금액" value={b.paid} />
          <Total label="앞으로 낼 금액" value={b.outstanding} />
        </tfoot>
      </table>
      {estimated.count > 0 && (
        <p className="rounded-lg bg-tewak-soft px-4 py-3 text-[15px]">
          총 예상 비용에는 공식 요금이 없어 추정한 금액이 섞여 있습니다. 장소{" "}
          {estimated.count}곳, 합계 {won(estimated.amount)}입니다.
        </p>
      )}
      <p className="text-sm text-basalt">
        항공료는 포함하지 않습니다. {sample && "샘플 가격으로 계산한 "}
        예상치이며 실제 결제 금액과 다를 수 있습니다.
        {!sample && " 요금은 방문 전에 확인하세요."}
      </p>
    </div>
  );
}

function Total({
  label,
  value,
  strong,
}: {
  label: string;
  value: number;
  strong?: boolean;
}) {
  return (
    <tr className={strong ? "text-lg font-bold" : "text-basalt"}>
      <th
        scope="row"
        className={`text-left ${strong ? "pt-4 pb-1" : "py-1 font-normal"}`}
      >
        {label}
      </th>
      <td className={`text-right tabular-nums ${strong ? "pt-4 pb-1" : ""}`}>
        {won(value)}
      </td>
    </tr>
  );
}
