import type { Place } from "@/types";
import { officialRows, phoneHref } from "@/components/lib/place-info";

/** 실제 자료의 출처와 원문. 원문은 외부 문장이므로 HTML이 아닌 글자로만 그린다. */
export function PlaceDetails({ place }: { place: Place }) {
  const rows = officialRows(place);
  return (
    <div className="mt-1.5 text-sm text-basalt">
      {!place.isSample && (
        <p className="wrap-anywhere">출처: {place.source}. 방문 전 확인</p>
      )}
      {rows.length > 0 && (
        <details>
          <summary className="w-fit py-1.5 hover:text-ink">
            이용 정보 원문 보기
            <span className="sr-only">: {place.name}</span>
          </summary>
          <dl className="mt-1 space-y-2 rounded-lg bg-foam p-3.5">
            {rows.map(({ label, value }) => {
              const href = label === "전화" ? phoneHref(value) : undefined;
              return (
                <div key={label}>
                  <dt className="font-semibold">{label}</dt>
                  <dd className="wrap-anywhere whitespace-pre-line text-ink">
                    {href ? (
                      <a href={href} className="text-sea underline">
                        {value}
                      </a>
                    ) : (
                      value
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        </details>
      )}
    </div>
  );
}
