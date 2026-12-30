"use client";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Camera,
  ChevronDown,
  Coffee,
  Landmark,
  LoaderCircle,
  Mountain,
  ShoppingBag,
  Sunset,
  Users,
  Utensils,
  Waves,
  type LucideIcon,
} from "lucide-react";
import { days, interests, maxMoney, type Preferences } from "@/types";
import { cn } from "@/components/lib/cn";
import { dateLabel, peopleLabel, won } from "@/components/lib/format";
import {
  validatePreferences,
  type FieldErrors,
} from "@/components/lib/validate";
import { Button } from "@/components/ui/button";
import {
  Checkbox,
  controlClass,
  Field,
  Input,
  MoneyInput,
  Segmented,
  Stepper,
} from "@/components/ui/field";
import { useTripStore } from "@/stores/trip-store";

const interestIcons: Record<(typeof interests)[number], LucideIcon> = {
  자연경관: Mountain,
  "맛집 탐방": Utensils,
  "카페 투어": Coffee,
  액티비티: Waves,
  휴양: Sunset,
  가족여행: Users,
  "문화·역사": Landmark,
  쇼핑: ShoppingBag,
  "사진 명소": Camera,
};
const transports = [
  { value: "렌터카", label: "렌터카" },
  { value: "대중교통", label: "대중교통" },
  { value: "택시", label: "택시" },
  { value: "도보", label: "도보" },
] as const;
const styles = [
  { value: "여유롭게", label: "여유롭게" },
  { value: "보통", label: "보통" },
  { value: "알차게", label: "알차게" },
] as const;

const timeFields: (keyof Preferences)[] = [
  "arrival",
  "departure",
  "dayStart",
  "dayEnd",
  "buffer",
  "startLocation",
  "endLocation",
];
const costFields: (keyof Preferences)[] = [
  "accommodation",
  "hotelPaid",
  "transportPaid",
  "etc",
];

export function TripForm() {
  const p = useTripStore((s) => s.draft);
  const set = useTripStore((s) => s.setDraft);
  const generate = useTripStore((s) => s.generate);
  const busy = useTripStore((s) => s.run.status === "streaming");
  const config = useTripStore((s) => s.config);
  const [submitted, setSubmitted] = useState(false);
  const [openTime, setOpenTime] = useState(false);
  const [openCost, setOpenCost] = useState(false);

  const errors: FieldErrors = submitted ? validatePreferences(p) : {};
  const n = p.startDate && p.endDate ? days(p) : 0;

  function submit(e: FormEvent) {
    e.preventDefault();
    const found = validatePreferences(p);
    setSubmitted(true);
    if (!Object.keys(found).length) {
      void generate();
      return;
    }
    // 접힌 영역 안에 오류가 있으면 펼친 다음 첫 필드로 이동한다.
    if (timeFields.some((k) => found[k])) setOpenTime(true);
    if (costFields.some((k) => found[k])) setOpenCost(true);
    const first = Object.keys(found)[0];
    requestAnimationFrame(() =>
      document.getElementById(`trip-${first}`)?.focus(),
    );
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="여행 조건"
      className="relative -mt-44 rounded-2xl bg-white shadow-panel ring-1 ring-line sm:-mt-52"
    >
      <div className="grid gap-x-5 gap-y-6 p-5 sm:p-8 md:grid-cols-6">
        <Field
          id="trip-startDate"
          label="가는 날"
          error={errors.startDate}
          className="md:col-span-2"
        >
          <Input
            id="trip-startDate"
            type="date"
            // 연도를 4자리로 제한해 숫자를 이어서 입력할 수 있게 한다.
            max="9999-12-31"
            value={p.startDate}
            aria-invalid={!!errors.startDate}
            aria-describedby="trip-startDate-note"
            onChange={(e) => {
              const startDate = e.target.value;
              set({
                startDate,
                // 오는 날이 더 빠르면 당일 여행으로 맞춰 둔다.
                ...(startDate > p.endDate && { endDate: startDate }),
              });
            }}
          />
        </Field>
        <Field
          id="trip-endDate"
          label="오는 날"
          error={errors.endDate}
          hint={
            n >= 1 && n <= 7 ? tripLength(n) : "최대 7일까지 만들 수 있습니다."
          }
          className="md:col-span-2"
        >
          <Input
            id="trip-endDate"
            type="date"
            // 연도를 4자리로 제한해 숫자를 이어서 입력할 수 있게 한다.
            max="9999-12-31"
            value={p.endDate}
            min={p.startDate || undefined}
            aria-invalid={!!errors.endDate}
            aria-describedby="trip-endDate-note"
            onChange={(e) => set({ endDate: e.target.value })}
          />
        </Field>
        <Field
          id="trip-budget"
          label="총예산"
          error={errors.budget}
          hint="항공료를 뺀 전체 인원 예산"
          className="md:col-span-2"
        >
          <MoneyInput
            id="trip-budget"
            value={p.budget}
            invalid={!!errors.budget}
            onChange={(budget) => set({ budget })}
          />
          <BudgetButtons />
        </Field>

        <div className="grid grid-cols-2 gap-3 md:col-span-3 lg:col-span-2">
          <Field id="trip-adults" label="성인">
            <Stepper
              id="trip-adults"
              label="성인"
              value={p.adults}
              min={1}
              max={30}
              onChange={(adults) => set({ adults })}
            />
          </Field>
          <Field id="trip-children" label="어린이">
            <Stepper
              id="trip-children"
              label="어린이"
              value={p.children}
              min={0}
              max={30}
              onChange={(children) => set({ children })}
            />
          </Field>
        </div>
        <Segmented
          name="transportation"
          legend="이동 수단"
          options={transports}
          value={p.transportation}
          onChange={(transportation) => set({ transportation })}
          className="md:col-span-3 lg:col-span-2"
        />
        <Segmented
          name="travelStyle"
          legend="여행 속도"
          options={styles}
          value={p.travelStyle}
          onChange={(travelStyle) => set({ travelStyle })}
          className="md:col-span-6 lg:col-span-2"
        />

        <fieldset
          className="min-w-0 md:col-span-6"
          aria-describedby="trip-interests-note"
        >
          <legend className="mb-2 text-sm font-semibold">
            무엇을 좋아하세요?
            <span className="ml-2 font-normal text-basalt">
              여러 개 고를 수 있어요
            </span>
          </legend>
          <div className="flex flex-wrap gap-2">
            {interests.map((name, i) => {
              const Icon = interestIcons[name];
              const checked = p.interests.includes(name);
              return (
                <label
                  key={name}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3.5 text-[15px] font-medium transition-colors hover:border-lagoon has-checked:border-lagoon has-checked:bg-shallow has-checked:font-bold has-checked:text-lagoon-deep has-focus-visible:outline-3 has-focus-visible:outline-lagoon"
                >
                  <input
                    id={i === 0 ? "trip-interests" : undefined}
                    type="checkbox"
                    className="sr-only"
                    checked={checked}
                    aria-invalid={!!errors.interests}
                    aria-describedby="trip-interests-note"
                    onChange={() =>
                      set({
                        interests: checked
                          ? p.interests.filter((x) => x !== name)
                          : [...p.interests, name],
                      })
                    }
                  />
                  <Icon className="size-4.5" aria-hidden />
                  {name}
                </label>
              );
            })}
          </div>
          {errors.interests && (
            <p id="trip-interests-note" className="mt-1.5 text-sm text-danger">
              {errors.interests}
            </p>
          )}
        </fieldset>

        <Field
          id="trip-notes"
          label="더 바라는 점"
          error={errors.notes}
          className="md:col-span-6"
        >
          <textarea
            id="trip-notes"
            rows={2}
            maxLength={1000}
            value={p.notes}
            aria-invalid={!!errors.notes}
            aria-describedby="trip-notes-note"
            placeholder="예: 부모님과 함께라 많이 걷지 않았으면 해요. 비가 오면 실내 위주로 부탁해요."
            className={cn(controlClass, "h-auto min-h-20 py-2.5")}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </Field>
      </div>

      <TimeSection open={openTime} setOpen={setOpenTime} errors={errors} />
      <CostSection open={openCost} setOpen={setOpenCost} errors={errors} />

      <div className="flex flex-wrap items-center justify-between gap-4 border-t p-5 sm:px-8 sm:py-6">
        <div className="text-[15px] text-basalt">
          <p className="font-semibold text-ink">
            {n >= 1 && n <= 7
              ? `${dateLabel(p.startDate)}부터 ${tripLength(n)}, ${peopleLabel(p)}`
              : "여행 날짜를 선택하세요"}
          </p>
          {errors.form ? (
            <p className="text-danger">{errors.form}</p>
          ) : (
            <p>
              {p.budget
                ? `예산 ${won(p.budget)}, 항공권 제외`
                : "총예산을 입력하세요"}
            </p>
          )}
        </div>
        <Button
          type="submit"
          size="lg"
          className="max-sm:w-full"
          disabled={busy || !config?.configured}
        >
          {busy && <LoaderCircle className="animate-spin" />}
          {busy ? "일정을 만드는 중" : "일정 만들기"}
        </Button>
      </div>
    </form>
  );
}

const tripLength = (n: number) => (n === 1 ? "당일 여행" : `${n - 1}박 ${n}일`);

const budgetSteps = [100, 10, 1];
function BudgetButtons() {
  const budget = useTripStore((s) => s.draft.budget);
  const set = useTripStore((s) => s.setDraft);
  const [spoken, setSpoken] = useState("");
  function change(next: number) {
    set({ budget: next });
    setSpoken(`총예산 ${won(next)}`);
  }
  const style = "px-0 text-sm tabular-nums";
  return (
    <div className="mt-1.5 grid grid-cols-2 gap-1.5 min-[360px]:grid-cols-4 md:grid-cols-2 lg:grid-cols-4">
      {budgetSteps.map((step) => (
        <Button
          key={step}
          variant="outline"
          className={style}
          aria-label={`총예산에 ${step}만원 더하기`}
          disabled={budget >= maxMoney}
          onClick={() => change(Math.min(budget + step * 10_000, maxMoney))}
        >
          +{step}만원
        </Button>
      ))}
      <Button
        variant="outline"
        className={style}
        aria-label="총예산 초기화"
        onClick={() => change(0)}
      >
        초기화
      </Button>
      {/* 버튼은 입력칸의 값을 바꾸므로 바뀐 금액을 화면 낭독기에 따로 알린다. */}
      <span role="status" className="sr-only">
        {spoken}
      </span>
    </div>
  );
}

type SectionProps = {
  open: boolean;
  setOpen: (open: boolean) => void;
  errors: FieldErrors;
};

function Section({
  title,
  summary,
  open,
  setOpen,
  children,
}: Omit<SectionProps, "errors"> & {
  title: string;
  summary: string;
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="group border-t"
    >
      <summary className="flex min-h-16 list-none items-center gap-4 px-5 py-3 hover:bg-foam sm:px-8 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-4">
          <span className="block font-bold">{title}</span>
          <span className="block truncate text-sm text-basalt">{summary}</span>
        </span>
        <ChevronDown
          className="size-5 shrink-0 text-basalt transition-transform group-open:rotate-180"
          aria-hidden
        />
      </summary>
      <div className="grid gap-5 px-5 pt-2 pb-7 sm:grid-cols-2 sm:px-8 lg:grid-cols-4">
        {children}
      </div>
    </details>
  );
}

function TimeSection({ open, setOpen, errors }: SectionProps) {
  const p = useTripStore((s) => s.draft);
  const set = useTripStore((s) => s.setDraft);
  const places = useTripStore((s) => s.places);
  const placesError = useTripStore((s) => s.placesError);
  const loadPlaces = useTripStore((s) => s.loadPlaces);
  const debug = useTripStore((s) => s.config?.debug);
  // 장소 목록 API는 개발자 모드에서만 열려 있어 그때만 자동 완성에 쓴다.
  useEffect(() => {
    if (open && debug) void loadPlaces();
  }, [open, debug, loadPlaces]);

  const time = (
    key: "arrival" | "departure" | "dayStart" | "dayEnd",
    label: string,
  ) => (
    <Field id={`trip-${key}`} label={label} error={errors[key]}>
      <Input
        id={`trip-${key}`}
        type="time"
        value={p[key]}
        aria-invalid={!!errors[key]}
        aria-describedby={`trip-${key}-note`}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </Field>
  );
  const location = (key: "startLocation" | "endLocation", label: string) => (
    <Field
      id={`trip-${key}`}
      label={label}
      error={errors[key]}
      className="lg:col-span-2"
    >
      <Input
        id={`trip-${key}`}
        list="trip-places"
        maxLength={60}
        value={p[key]}
        aria-invalid={!!errors[key]}
        aria-describedby={`trip-${key}-note trip-location-note`}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </Field>
  );
  return (
    <Section
      title="시간과 장소"
      summary={`${p.arrival} 도착, ${p.departure} 출발, 하루 ${p.dayStart}~${p.dayEnd}`}
      open={open}
      setOpen={setOpen}
    >
      {time("arrival", "제주 도착 시각")}
      {time("departure", "제주 출발 시각")}
      {time("dayStart", "하루 시작")}
      {time("dayEnd", "하루 종료")}
      {location("startLocation", "첫날 출발 장소")}
      {location("endLocation", "마지막 날 도착 장소")}
      <datalist id="trip-places">
        <option value="제주국제공항" />
        {places.map((x) => (
          <option key={x.id} value={x.name} />
        ))}
      </datalist>
      <Field
        id="trip-buffer"
        label="출발 전 여유 시간(분)"
        error={errors.buffer}
        className="lg:col-span-2"
      >
        <Input
          id="trip-buffer"
          type="number"
          inputMode="numeric"
          min={0}
          max={240}
          step={10}
          value={p.buffer}
          aria-invalid={!!errors.buffer}
          aria-describedby="trip-buffer-note"
          onChange={(e) => set({ buffer: Math.trunc(Number(e.target.value)) })}
        />
      </Field>
      <p
        id="trip-location-note"
        className="self-end text-sm text-basalt sm:col-span-2"
      >
        {debug === false &&
          "추천 목록에는 공항만 나옵니다. 다른 곳은 만든 일정에 표시된 장소 이름을 그대로 적어 주세요. "}
        장소는 제주국제공항 또는 등록된 장소의 이름으로 적어 주세요. 등록되지
        않은 이름은 공항을 기준으로 이동 시간을 추정합니다.
        {placesError && ` 장소 목록을 불러오지 못했습니다: ${placesError}`}
      </p>
    </Section>
  );
}

function CostSection({ open, setOpen, errors }: SectionProps) {
  const p = useTripStore((s) => s.draft);
  const set = useTripStore((s) => s.setDraft);
  const booked = (b: boolean) => (b ? "예약함" : "예약 전");
  return (
    <Section
      title="예약과 비용"
      summary={`숙소 ${booked(p.hotelBooked)}, 교통 ${booked(p.transportBooked)}, 예비비 ${won(p.etc)}`}
      open={open}
      setOpen={setOpen}
    >
      <div className="space-y-2 sm:col-span-1 lg:col-span-2">
        <h3 className="font-bold">숙소</h3>
        <Field
          id="trip-accommodation"
          label={p.hotelBooked ? "예약한 숙소" : "원하는 숙소"}
          error={errors.accommodation}
        >
          <Input
            id="trip-accommodation"
            maxLength={50}
            value={p.accommodation}
            aria-invalid={!!errors.accommodation}
            aria-describedby="trip-accommodation-note"
            placeholder={
              p.hotelBooked
                ? "예: 서귀포 바다 호텔"
                : "예: 바다가 보이는 조용한 곳"
            }
            onChange={(e) => set({ accommodation: e.target.value })}
          />
        </Field>
        <Checkbox
          checked={p.hotelBooked}
          onChange={(hotelBooked) =>
            // 숨은 칸에 남은 금액이 입력 검사를 막지 않도록 비운다.
            set({ hotelBooked, ...(!hotelBooked && { hotelPaid: 0 }) })
          }
        >
          이미 예약했어요
        </Checkbox>
        {p.hotelBooked && (
          <Field
            id="trip-hotelPaid"
            label="숙소 결제 금액"
            error={errors.hotelPaid}
          >
            <MoneyInput
              id="trip-hotelPaid"
              value={p.hotelPaid}
              invalid={!!errors.hotelPaid}
              onChange={(hotelPaid) => set({ hotelPaid })}
            />
          </Field>
        )}
        <Checkbox
          checked={p.includeHotel}
          onChange={(includeHotel) => set({ includeHotel })}
        >
          총예산에 숙박비 포함
        </Checkbox>
      </div>
      <div className="space-y-2 sm:col-span-1 lg:col-span-2">
        <h3 className="font-bold">교통과 예비비</h3>
        <Field id="trip-etc" label="예비비" error={errors.etc}>
          <MoneyInput
            id="trip-etc"
            value={p.etc}
            invalid={!!errors.etc}
            onChange={(etc) => set({ etc })}
          />
        </Field>
        <Checkbox
          checked={p.transportBooked}
          onChange={(transportBooked) =>
            set({
              transportBooked,
              ...(!transportBooked && { transportPaid: 0 }),
            })
          }
        >
          교통편을 이미 예약했어요
        </Checkbox>
        {p.transportBooked && (
          <Field
            id="trip-transportPaid"
            label="교통 결제 금액"
            error={errors.transportPaid}
          >
            <MoneyInput
              id="trip-transportPaid"
              value={p.transportPaid}
              invalid={!!errors.transportPaid}
              onChange={(transportPaid) => set({ transportPaid })}
            />
          </Field>
        )}
        <Checkbox
          checked={p.includeTransport}
          onChange={(includeTransport) => set({ includeTransport })}
        >
          총예산에 교통비 포함
        </Checkbox>
      </div>
    </Section>
  );
}
