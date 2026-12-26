import { cn } from "@/components/lib/cn";

const preview = (value: object) =>
  Array.isArray(value)
    ? `목록 ${value.length}개`
    : `필드 ${Object.keys(value).length}개`;

/** 입력·출력·상태를 받은 그대로 펼쳐 보는 트리. */
export function JsonView({
  value,
  depth = 0,
}: {
  value: unknown;
  depth?: number;
}) {
  if (value === undefined) return <span className="text-basalt">값 없음</span>;
  if (value === null || typeof value !== "object")
    return (
      <span
        className={cn(
          "whitespace-pre-wrap",
          typeof value === "string" ? "text-lagoon-deep" : "text-sea-deep",
        )}
      >
        {value === "" ? "(빈 문자열)" : String(value)}
      </span>
    );
  const entries = Object.entries(value);
  if (!entries.length)
    return (
      <span className="text-basalt">
        {Array.isArray(value) ? "빈 목록" : "빈 객체"}
      </span>
    );
  return (
    <ul
      className={cn("min-w-0 space-y-1 text-sm", depth > 0 && "border-l pl-3")}
    >
      {entries.map(([key, child]) =>
        child !== null &&
        typeof child === "object" &&
        Object.keys(child).length ? (
          <li key={key}>
            <details open={depth < 1}>
              <summary className="w-fit">
                <span className="font-semibold">{key}</span>{" "}
                <span className="text-basalt">{preview(child)}</span>
              </summary>
              <div className="mt-1 ml-1">
                <JsonView value={child} depth={depth + 1} />
              </div>
            </details>
          </li>
        ) : (
          <li key={key}>
            <span className="mr-2 font-semibold">{key}</span>
            <JsonView value={child} depth={depth + 1} />
          </li>
        ),
      )}
    </ul>
  );
}
