import { create } from "zustand";
import {
  defaults,
  type Log,
  type Place,
  type Preferences,
  type Trip,
} from "@/types";
import { ApiError, errorMessage, getJson, streamTrip } from "@/hooks/api";
import {
  normalizeConfig,
  type AppConfig,
  type ConfigResponse,
} from "@/components/lib/ai-mode";
import { localIso } from "@/components/lib/format";
import { upsertLog } from "@/components/lib/workflow";

export type Action = "chat" | "lock" | "unlock" | "delete" | "replace";
type TripRequest = {
  path: "travel/generate" | "travel/revise" | "chat";
  body: unknown;
  label: string;
};
export type Run = {
  status: "idle" | "streaming" | "success" | "error";
  logs: Log[];
  error?: string;
  startedAt?: number;
  lastEventAt?: number;
  request?: TripRequest;
};
export type Message = { role: "user" | "assistant"; text: string };

type Store = {
  config: AppConfig | null;
  configError: string | null;
  draft: Preferences;
  trip: Trip | null;
  run: Run;
  messages: Message[];
  places: Place[];
  placesError: string | null;
  openError: string | null;
  loadConfig: () => Promise<void>;
  loadPlaces: () => Promise<void>;
  setDraft: (patch: Partial<Preferences>) => void;
  generate: () => Promise<void>;
  revise: (
    action: Action,
    options: { message?: string; place?: Place },
  ) => Promise<void>;
  retry: () => Promise<void>;
  openThread: (threadId: string) => Promise<void>;
};

const actionLabels: Record<Exclude<Action, "chat">, string> = {
  lock: "일정에 고정",
  unlock: "고정 해제",
  delete: "일정에서 삭제",
  replace: "다른 장소로 대체",
};

// GET /api/config가 세션 쿠키를 만든다. 동시에 두 번 부르면 세션이 갈라지므로 한 요청을 공유한다.
let configRequest: Promise<AppConfig> | null = null;
const fetchConfig = () =>
  (configRequest ??= getJson<ConfigResponse>("config")
    .then(normalizeConfig)
    .finally(() => {
      configRequest = null;
    }));

export const useTripStore = create<Store>()((set, get) => {
  async function execute(request: TripRequest) {
    // 서버는 세션마다 한 요청만 처리하므로 화면에서도 중복 실행을 막는다.
    if (get().run.status === "streaming") return;
    set({
      run: { status: "streaming", logs: [], request, startedAt: Date.now() },
    });
    try {
      if (!get().config) await get().loadConfig();
      const trip = await streamTrip(request.path, request.body, (log) =>
        set(({ run }) => ({
          run: {
            ...run,
            logs: upsertLog(run.logs, log),
            lastEventAt: Date.now(),
          },
        })),
      );
      const reply: Message = {
        role: "assistant",
        text: trip.finalResponse || "일정을 갱신했습니다.",
      };
      set(({ run, messages }) => ({
        trip,
        openError: null,
        run: { ...run, status: "success" },
        messages:
          request.path === "travel/generate" ? [reply] : [...messages, reply],
      }));
    } catch (e) {
      set(({ run }) => ({
        run: { ...run, status: "error", error: errorMessage(e) },
      }));
      // 세션이 만료됐다면 새 세션을 먼저 받아 두어야 재시도가 통한다.
      if (!(e instanceof ApiError && e.status === 401)) return;
    }
    await get().loadConfig();
  }

  return {
    config: null,
    configError: null,
    draft: defaults,
    trip: null,
    run: { status: "idle", logs: [] },
    messages: [],
    places: [],
    placesError: null,
    openError: null,

    async loadConfig() {
      try {
        const config = await fetchConfig();
        set(({ draft }) => ({
          config,
          configError: null,
          // 오늘 날짜는 브라우저에서만 정해야 서버 렌더링 결과와 어긋나지 않는다.
          draft: draft.startDate
            ? draft
            : { ...draft, startDate: localIso(14), endDate: localIso(16) },
        }));
      } catch (e) {
        set({ configError: errorMessage(e) });
      }
    },

    async loadPlaces() {
      if (get().places.length) return;
      try {
        set({ places: await getJson<Place[]>("knowledge"), placesError: null });
      } catch (e) {
        set({ placesError: errorMessage(e) });
      }
    },

    setDraft: (patch) =>
      set(({ draft }) => ({ draft: { ...draft, ...patch } })),

    generate: () =>
      execute({
        path: "travel/generate",
        body: get().draft,
        label: "새 일정 만들기",
      }),

    async revise(action, { message = "", place }) {
      const { trip, run } = get();
      if (!trip || run.status === "streaming") return;
      const label =
        action === "chat"
          ? message
          : `${place?.name ?? "선택한 장소"}: ${actionLabels[action]}`;
      set(({ messages }) => ({
        messages: [...messages, { role: "user", text: label }],
      }));
      await execute({
        path: action === "chat" ? "chat" : "travel/revise",
        body: {
          threadId: trip.threadId,
          message,
          action,
          ...(place && { placeId: place.id }),
        },
        label,
      });
    },

    async retry() {
      const { request } = get().run;
      if (request) await execute(request);
    },

    async openThread(threadId) {
      if (get().run.status === "streaming") return;
      try {
        const trip = await getJson<Trip>(`travel/${threadId}`);
        set({
          trip,
          draft: trip.preferences,
          openError: null,
          run: { status: "idle", logs: [] },
          messages: [{ role: "assistant", text: trip.finalResponse }],
        });
      } catch (e) {
        set({ openError: errorMessage(e) });
      }
    },
  };
});
