import type { ComponentProps, ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/components/lib/cn";
import { editMoney } from "@/components/lib/money";

export const controlClass =
  "h-11 w-full min-w-0 rounded-lg border bg-white px-3 text-[15px] text-ink transition-colors placeholder:text-basalt/70 hover:border-sea/50 aria-invalid:border-danger disabled:bg-foam disabled:text-basalt";

type FieldProps = {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  className?: string;
};
export function Field({
  id,
  label,
  hint,
  error,
  children,
  className,
}: FieldProps) {
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-note`} className="mt-1.5 text-sm text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${id}-note`} className="mt-1.5 text-sm text-basalt">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(controlClass, className)} {...props} />;
}

/** 아이콘뿐 아니라 칸 어디를 눌러도 브라우저 달력이 열리는 날짜 칸 */
export function DateInput(props: ComponentProps<"input">) {
  return (
    <Input
      type="date"
      // 연도를 4자리로 제한해 숫자를 이어서 입력할 수 있게 한다.
      max="9999-12-31"
      onClick={(e) => {
        try {
          e.currentTarget.showPicker();
        } catch {
          // 달력을 열 수 없는 브라우저에서는 직접 입력한다.
        }
      }}
      {...props}
    />
  );
}

type MoneyProps = {
  id: string;
  value: number;
  onChange: (value: number) => void;
  invalid?: boolean;
};
/** 숫자만 받아 천 단위 쉼표로 보여 준다. */
export function MoneyInput({ id, value, onChange, invalid }: MoneyProps) {
  return (
    <div className="relative">
      <Input
        id={id}
        inputMode="numeric"
        autoComplete="off"
        className="pr-9 tabular-nums"
        aria-invalid={invalid}
        aria-describedby={`${id}-note`}
        value={value ? value.toLocaleString("ko-KR") : ""}
        placeholder="0"
        onChange={({ target }) => {
          const next = editMoney(
            target.value,
            target.selectionStart ?? target.value.length,
          );
          onChange(next.value);
          // React가 같은 값을 다시 쓰지 않도록 먼저 맞춰 두면 커서가 끝으로 튀지 않는다.
          target.value = next.text;
          target.setSelectionRange(next.caret, next.caret);
        }}
      />
      <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-basalt">
        원
      </span>
    </div>
  );
}

type StepperProps = {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
};
export function Stepper({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: StepperProps) {
  const button =
    "grid size-10 place-items-center rounded-md text-sea hover:bg-shallow disabled:cursor-not-allowed disabled:text-basalt/40";
  return (
    <div className="flex h-11 items-center justify-between rounded-lg border bg-white">
      <button
        type="button"
        className={button}
        aria-label={`${label} 줄이기`}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        <Minus className="size-4" />
      </button>
      <output
        id={id}
        aria-live="polite"
        className="font-semibold whitespace-nowrap tabular-nums"
      >
        {value}명
      </output>
      <button
        type="button"
        className={button}
        aria-label={`${label} 늘리기`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus className="size-4" />
      </button>
    </div>
  );
}

type CheckProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
};
export function Checkbox({
  checked,
  onChange,
  children,
  disabled,
}: CheckProps) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[15px]">
      <input
        type="checkbox"
        className="size-5 shrink-0 accent-lagoon"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

type SegmentedProps<T extends string> = {
  name: string;
  legend: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
};
export function Segmented<T extends string>({
  name,
  legend,
  options,
  value,
  onChange,
  className,
}: SegmentedProps<T>) {
  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className="mb-1.5 text-sm font-semibold">{legend}</legend>
      <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-foam p-1">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1 text-center text-sm font-medium whitespace-nowrap text-basalt transition-colors hover:text-ink has-checked:bg-white has-checked:font-bold has-checked:text-sea has-checked:shadow-sm has-focus-visible:outline-3 has-focus-visible:outline-lagoon"
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value === o.value}
              onChange={() => onChange(o.value)}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
