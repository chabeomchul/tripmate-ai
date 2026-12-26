import { create } from "zustand";
import {
  defaults,
  type Log,
  type Place,
  type Preferences,
  type Trip,
} from "@/types";
import {
  ApiError,
  DisconnectedError,
  errorMessage,
  getJson,
  streamTrip,
} from "@/hooks/api";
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
/** 결과를 모르는 요청을 서버 기록에서 찾을 때 쓰는 단서. */
type Pending = { runId?: string; threadId?: string; knownRunIds: string[] };
export type Run = {
  status: "idle" | "streaming" | "success" | "error";
  logs: Log[];
  error?: string;
  startedAt?: number;
  lastEventAt?: number;
  request?: TripRequest;
  /** 끊긴 요청의 결과를 서버에서 확인하는 중 */
  recovering?: boolean;
  pending?: Pending;
  /** 세션이 바뀌어 이 일정을 더 수정할 수 없음 */
  threadLost?: boolean;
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
  regenerate: () => Promise<void>;
  stopWaiting: () => void;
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

/** 끊긴 요청의 결과를 서버에서 다시 찾는 간격과 한도. */
export const recovery = { intervalMs: 3000, limitMs: 300_000 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const unknownResult =
  "연결이 끊겨 결과를 확인하지 못했습니다. 다시 시도하면 서버에 저장된 결과가 있는지 먼저 확인합니다.";
const lostThread =
  "세션이 만료되어 이 일정은 더 수정할 수 없습니다. 같은 조건으로 새 일정을 만들 수 있습니다.";
const isEdit = (request: TripRequest) => request.path !== "travel/generate";
const isLost = (e: unknown) =>
  e instanceof ApiError && (e.status === 401 || e.status === 404);

export const useTripStore = create<Store>()((set, get) => {
  // 화면의 일정을 바꾸는 작업마다 번호를 매기고, 마지막 번호의 응답만 반영한다.
  let ticket = 0;

  const patchRun = (patch: Partial<Run>) =>
    set(({ run }) => ({ run: { ...run, ...patch } }));

  /** 서버 기록에서 끊긴 요청의 결과를 찾는다. 아직 없으면 undefined. */
  async function findResult({ runId, threadId, knownRunIds }: Pending) {
    const config = await fetchConfig();
    set({ config, configError: null });
    const done = config.history.find((h) =>
      runId
        ? h.runId === runId
        : h.threadId === threadId && !knownRunIds.includes(h.runId),
    );
    if (done) return getJson<Trip>(`travel/${done.threadId}`);
    // 기록에 이 여행이 아예 없으면 세션이 사라졌는지 확인한다. 사라졌다면 404가 난다.
    if (threadId && !config.history.some((h) => h.threadId === threadId))
      await getJson<Trip>(`travel/${threadId}`);
  }

  async function waitForResult(pending: Pending, isCurrent: () => boolean) {
    const deadline = Date.now() + recovery.limitMs;
    while (isCurrent() && Date.now() < deadline) {
      try {
        const trip = await findResult(pending);
        if (trip) return trip;
      } catch (e) {
        // 네트워크가 돌아올 때까지는 계속 확인하고, 세션이 사라졌으면 멈춘다.
        if (isLost(e)) throw e;
      }
      await sleep(recovery.intervalMs);
    }
  }

  async function execute(request: TripRequest, unresolved?: Pending) {
    // 서버는 세션마다 한 요청만 처리하므로 화면에서도 중복 실행을 막는다.
    if (get().run.status === "streaming") return;
    const mine = ++ticket;
    const isCurrent = () => ticket === mine;
    set({
      run: {
        status: "streaming",
        logs: [],
        request,
        startedAt: Date.now(),
        recovering: !!unresolved,
        pending: unresolved,
      },
    });

    function finish(trip: Trip) {
      const reply: Message = {
        role: "assistant",
        text: trip.finalResponse || "일정을 갱신했습니다.",
      };
      set(({ run, messages }) => ({
        trip,
        openError: null,
        run: {
          status: "success",
          request,
          startedAt: run.startedAt,
          // 끊긴 동안 놓친 로그는 저장된 실행 기록으로 채운다.
          logs:
            run.recovering && trip.executionLogs.length
              ? trip.executionLogs
              : run.logs,
        },
        messages: isEdit(request) ? [...messages, reply] : [reply],
      }));
      return get().loadConfig();
    }
    async function fail(e: unknown, pending?: Pending) {
      const threadLost = isEdit(request) && isLost(e);
      patchRun({
        status: "error",
        recovering: false,
        threadLost,
        pending: threadLost ? undefined : pending,
        error: threadLost ? lostThread : errorMessage(e),
      });
      // 세션이 만료됐다면 새 세션을 먼저 받아 두어야 새 요청이 통한다.
      if (e instanceof ApiError && e.status === 401) await get().loadConfig();
    }

    // 결과를 모르는 요청은 이미 반영됐을 수 있으므로 보내기 전에 먼저 확인한다.
    if (unresolved) {
      try {
        const trip = await findResult(unresolved);
        if (!isCurrent()) return;
        if (trip) return finish(trip);
      } catch (e) {
        if (isCurrent())
          await fail(isLost(e) ? e : new Error(unknownResult), unresolved);
        return;
      }
      patchRun({ recovering: false });
    }

    if (!get().config) await get().loadConfig();
    const { config, trip: before } = get();
    const pending: Pending = {
      threadId: isEdit(request) ? before?.threadId : undefined,
      knownRunIds: [
        ...(config?.history.map((h) => h.runId) ?? []),
        ...(before ? [before.runId] : []),
      ],
    };
    try {
      const trip = await streamTrip(request.path, request.body, (log) => {
        pending.runId = log.runId;
        patchRun({
          logs: upsertLog(get().run.logs, log),
          lastEventAt: Date.now(),
        });
      });
      return finish(trip);
    } catch (e) {
      // 다시 보냈는데 409라면 처음 요청이 아직 실행 중이라는 뜻이다.
      const stillRunning =
        unresolved && e instanceof ApiError && e.status === 409;
      if (!stillRunning && !(e instanceof DisconnectedError)) return fail(e);
      const target = stillRunning ? unresolved : pending;
      // 새 일정은 runId 없이는 내 결과인지 알 수 없다. 수정은 여행 ID로 찾을 수 있다.
      if (!target.runId && !target.threadId) return fail(e);
      patchRun({ recovering: true, pending: target });
      try {
        // runId도 받지 못했다면 서버에 닿지 않았을 수 있어 한 번만 확인한다.
        const trip =
          target.runId || stillRunning
            ? await waitForResult(target, isCurrent)
            : await findResult(target);
        if (!isCurrent()) return;
        if (trip) return finish(trip);
        return fail(new Error(unknownResult), target);
      } catch (error) {
        if (isCurrent())
          await fail(isLost(error) ? error : new Error(unknownResult), target);
      }
    }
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
      const { request, pending, threadLost } = get().run;
      if (request && !threadLost) await execute(request, pending);
    },

    async regenerate() {
      const { trip, run } = get();
      if (!trip || run.status === "streaming") return;
      set({ draft: trip.preferences });
      await get().generate();
    },

    stopWaiting() {
      if (!get().run.recovering) return;
      ticket++;
      patchRun({ status: "error", recovering: false, error: unknownResult });
    },

    async openThread(threadId) {
      if (get().run.status === "streaming") return;
      const mine = ++ticket;
      try {
        const trip = await getJson<Trip>(`travel/${threadId}`);
        if (ticket !== mine) return;
        set({
          trip,
          draft: trip.preferences,
          openError: null,
          run: { status: "idle", logs: [] },
          messages: [{ role: "assistant", text: trip.finalResponse }],
        });
      } catch (e) {
        if (ticket === mine) set({ openError: errorMessage(e) });
      }
    },
  };
});
