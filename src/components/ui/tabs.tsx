"use client";
import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "@/components/lib/cn";

type TabsProps<T extends string> = {
  id: string;
  label: string;
  tabs: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  variant?: "line" | "pill";
  className?: string;
};
/** 좌우 방향키로 이동할 수 있는 탭 목록. 패널은 TabPanel과 같은 id로 연결한다. */
export function Tabs<T extends string>({
  id,
  label,
  tabs,
  value,
  onChange,
  variant = "line",
  className,
}: TabsProps<T>) {
  function move(e: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = tabs.findIndex((t) => t.value === value);
    const next = tabs[(at + step + tabs.length) % tabs.length];
    onChange(next.value);
    document.getElementById(`${id}-tab-${next.value}`)?.focus();
  }
  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={move}
      className={cn(
        "flex overflow-x-auto [scrollbar-width:none]",
        variant === "line" ? "gap-6 border-b" : "gap-2 p-1",
        className,
      )}
    >
      {tabs.map((t) => {
        const selected = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            id={`${id}-tab-${t.value}`}
            aria-selected={selected}
            aria-controls={`${id}-panel-${t.value}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.value)}
            className={cn(
              "min-h-11 shrink-0 text-[15px] font-semibold whitespace-nowrap -outline-offset-3 transition-colors",
              variant === "line"
                ? "border-b-3 border-transparent px-0.5 text-basalt hover:text-ink"
                : "rounded-lg border bg-white px-4 text-basalt hover:border-sea",
              selected &&
                (variant === "line"
                  ? "border-sea text-sea"
                  : "border-sea bg-sea text-white"),
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

type PanelProps = {
  id: string;
  value: string;
  children: ReactNode;
  className?: string;
};
export function TabPanel({ id, value, children, className }: PanelProps) {
  return (
    <div
      role="tabpanel"
      id={`${id}-panel-${value}`}
      aria-labelledby={`${id}-tab-${value}`}
      className={className}
    >
      {children}
    </div>
  );
}
