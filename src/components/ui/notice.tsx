import type { ReactNode } from "react";
import { CircleX, Info, TriangleAlert } from "lucide-react";
import { cn } from "@/components/lib/cn";

const styles = {
  info: { box: "bg-shallow text-ink", icon: Info },
  warning: { box: "bg-tewak-soft text-ink", icon: TriangleAlert },
  error: { box: "bg-danger-soft text-ink", icon: CircleX },
};
type NoticeProps = {
  tone?: keyof typeof styles;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
};
export function Notice({
  tone = "info",
  title,
  children,
  action,
  className,
}: NoticeProps) {
  const { box, icon: Icon } = styles[tone];
  return (
    <div
      role={tone === "error" ? "alert" : undefined}
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg px-4 py-3 text-[15px]",
        box,
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 basis-56 gap-3">
        <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0">
          {title && <p className="font-bold">{title}</p>}
          {children}
        </div>
      </div>
      {action}
    </div>
  );
}
