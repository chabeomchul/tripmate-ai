import type { ComponentProps } from "react";

export const dropdownSummary =
  "flex min-h-11 list-none items-center gap-1.5 rounded-lg px-2.5 text-[15px] font-semibold text-basalt hover:bg-foam hover:text-ink sm:px-3 [&::-webkit-details-marker]:hidden";
export const dropdownPanel =
  "absolute right-0 mt-1 rounded-xl border bg-white p-1.5 shadow-panel max-sm:fixed max-sm:inset-x-4 max-sm:top-17 max-sm:w-auto";

/** 상단 메뉴의 펼침 목록. Esc를 누르거나 초점이 밖으로 나가면 닫힌다. */
export function Dropdown(props: ComponentProps<"details">) {
  return (
    <details
      className="relative"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !e.currentTarget.open) return;
        e.currentTarget.open = false;
        e.currentTarget.querySelector("summary")?.focus();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget))
          e.currentTarget.open = false;
      }}
      {...props}
    />
  );
}
