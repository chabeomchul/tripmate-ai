import type { ReactNode } from "react";
import { cn } from "@/components/lib/cn";

const tones = {
  neutral: "bg-foam text-basalt",
  lagoon: "bg-shallow text-lagoon-deep",
  sea: "bg-[#e4f0fa] text-sea-deep",
  tewak: "bg-tewak-soft text-tewak-deep",
  danger: "bg-danger-soft text-danger",
};
export type Tone = keyof typeof tones;

type BadgeProps = { tone?: Tone; children: ReactNode; className?: string };
export function Badge({ tone = "neutral", children, className }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold whitespace-nowrap [&_svg]:size-3.5",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
