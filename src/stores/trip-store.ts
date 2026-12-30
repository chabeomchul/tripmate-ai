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
  LoginRequiredError,
  deleteJson,
  errorMessage,
  getJson,
  onLoginRequired,
  postJson,
  postLogin,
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
/** unknown은 busy가 없는 서버라 실행 중인지 실패했는지 구분할 수 없다는 뜻이다. */
type Check =
  { state: "done"; trip: Trip } | { state: "running" | "failed" | "unknown" };
export type Run = {
  status: "idle" | "streaming" | "success" | "error";
  logs: Log[];
  error?: string;
  startedAt?: number;
  lastEventAt?: number;
  request?: TripRequest;
  /** 끊긴 요청의 결과를 서버에서 확인하는 중 */
  recovering?: boolean;
  /** 연결이 끊긴 시각. 그 뒤로는 어디까지 진행됐는지 알 수 없다. */
  disconnectedAt?: number;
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
  /** 채팅 칸에 쓰고 아직 보내지 않은 글 */
  chatText: string;
  places: Place[];
  placesError: string | null;
  openError: string | null;
  /** 보고 있던 일정을 지워 화면에서 치웠음 */
  tripDeleted: boolean;
  /** 서버가 로그인을 요구했음 */
  loginRequired: boolean;
  loadConfig: () => Promise<void>;
  loadPlaces: () => Promise<void>;
  setDraft: (patch: Partial<Preferences>) => void;
  setChatText: (chatText: string) => void;
  /** 실패하면 서버가 답한 오류를 던진다. */
  login: (id: string, password: string) => Promise<void>;
  /** 로그아웃하지 못했으면 이유를 돌려준다. */
  logout: () => Promise<string | null>;
  dismissLogin: () => void;
  generate: () => Promise<void>;
  revise: (
    action: Action,
    options: { message?: string; place?: Place },
  ) => Promise<void>;
  retry: () => Promise<void>;
  regenerate: () => Promise<void>;
  stopWaiting: () => void;
  openThread: (threadId: string) => Promise<void>;
  /** 삭제하지 못했으면 이유를 돌려준다. */
  deleteThread: (threadId: string) => Promise<string | null>;
};

const actionLabels: Record<Exclude<Action, "chat">, string> = {
  lock: "일정에 고정",
  unlock: "고정 해제",
  delete: "일정에서 삭제",
  replace: "다른 장소로 대체",
};

// GET /api/config가 세션 쿠키를 만든다. 동시에 두 번 부르면 세션이 갈라지므로 한 요청을 공유한다.
type ConfigRequest = { order: number; response: Promise<AppConfig> };
let configRequest: ConfigRequest | null = null;
let configSent = 0;
const askConfig = (): ConfigRequest => ({
  order: ++configSent,
  response: getJson<ConfigResponse>("config").then(normalizeConfig),
});
function fetchConfig() {
  if (configRequest) return configRequest;
  const request = (configRequest = askConfig());
  // 그사이 새 요청으로 바뀌었다면 새 요청은 계속 공유해야 한다.
  const clear = () => {
    if (configRequest === request) configRequest = null;
  };
  request.response.then(clear, clear);
  return request;
}

/**
 * 끊긴 요청의 결과를 서버에서 다시 찾는 간격과 한도. 실행은 최대 300초이고, 강제로 끊긴
 * 실행의 busy는 그 뒤 만료되어야 꺼지므로 1분을 더 기다린다.
 */
export const recovery = { intervalMs: 3000, limitMs: 360_000 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const unknownResult =
  "연결이 끊겨 결과를 확인하지 못했습니다. 다시 시도하면 서버에 저장된 결과가 있는지 먼저 확인합니다.";
const failedRun = "서버에서 실행이 실패했습니다. 다시 시도하세요.";
const notProcessed =
  "연결이 끊겨 요청이 서버에서 처리되지 않았습니다. 다시 시도하세요.";
const lostThread =
  "세션이 만료되어 이 일정은 더 수정할 수 없습니다. 같은 조건으로 새 일정을 만들 수 있습니다.";
const deleteBusy =
  "일정을 만들거나 바꾸는 중에는 삭제할 수 없습니다. 끝난 뒤 다시 시도하세요.";
const isEdit = (request: TripRequest) => request.path !== "travel/generate";
/** 로그인 만료는 다시 로그인하면 이어서 할 수 있으므로 잃어버린 것이 아니다. */
const isLost = (e: unknown) =>
  e instanceof ApiError &&
  !(e instanceof LoginRequiredError) &&
  (e.status === 401 || e.status === 404);

/** 한 사람이 쓰던 내용. 로그아웃하거나 다른 ID로 로그인하면 모두 비운다. */
const personal = {
  draft: defaults,
  trip: null,
  run: { status: "idle", logs: [] },
  messages: [],
  chatText: "",
  openError: null,
  tripDeleted: false,
} satisfies Partial<Store>;

export const useTripStore = create<Store>()((set, get) => {
  // 화면의 일정을 바꾸는 작업마다 번호를 매기고, 마지막 번호의 응답만 반영한다.
  let ticket = 0;
  // 쓰는 사람이 바뀐 횟수. 앞 사람이 보낸 요청의 늦은 응답을 버리는 데 쓴다.
  let owner = 0;
  // 화면에 반영한 설정 요청의 번호. 이보다 먼저 보낸 요청의 늦은 응답은 버린다.
  let configShown = 0;
  // 삭제 응답을 기다리는 여행과 여는 중인 여행. 지운 일정이 다시 나타나지 않게 한다.
  let deleting: string | null = null;
  let opening: string | null = null;

  const patchRun = (patch: Partial<Run>) =>
    set(({ run }) => ({ run: { ...run, ...patch } }));

  function clearPersonal() {
    owner++;
    ticket++;
    set(personal);
  }
  /** 지금까지 보낸 설정 요청의 응답은 모두 버리고, 다음 요청부터 반영한다. */
  function dropSentConfigs() {
    configShown = configSent + 1;
    configRequest = null;
  }
  /** 받은 설정을 반영한다. 다른 탭에서 ID를 바꿨다면 앞 사람의 내용부터 지운다. */
  function accept(config: AppConfig, order: number) {
    if (order < configShown) return config;
    configShown = order;
    const before = get().config;
    if (before && (before.user ?? null) !== (config.user ?? null))
      clearPersonal();
    set(({ draft }) => ({
      config,
      configError: null,
      loginRequired: false,
      // 오늘 날짜는 브라우저에서만 정해야 서버 렌더링 결과와 어긋나지 않는다.
      draft: draft.startDate
        ? draft
        : { ...draft, startDate: localIso(14), endDate: localIso(16) },
    }));
    return config;
  }
  onLoginRequired(() => set({ loginRequired: true }));

  /** 진행 중인 요청을 나눠 쓰지 않고 지금 상태를 새로 묻는다. */
  async function freshConfig() {
    const { order, response } = askConfig();
    return accept(await response, order);
  }

  /**
   * 끊긴 요청이 끝났는지 서버에 묻는다. 서버는 결과를 history에 저장한 뒤 busy를 끄므로,
   * busy가 false인데 기록이 없으면 실패했거나 서버에 닿지 않은 것이다.
   */
  async function check(pending: Pending): Promise<Check> {
    const { runId, threadId, knownRunIds } = pending;
    // 요청 전에 출발한 응답을 나눠 쓰면 옛 상태로 판단하게 되므로 항상 새로 묻는다.
    const ask = async () => {
      const config = await freshConfig();
      const done = config.history.find((h) =>
        runId
          ? h.runId === runId
          : h.threadId === threadId && !knownRunIds.includes(h.runId),
      );
      return { config, done };
    };
    let { config, done } = await ask();
    // 다른 인스턴스가 답하면 history를 읽은 뒤 busy를 읽기 전에 실행이 끝났을 수 있다.
    // busy가 꺼진 것을 본 다음에 다시 읽은 history에는 끝난 결과가 반드시 있다.
    if (!done && config.busy === false) ({ config, done } = await ask());
    if (done)
      return {
        state: "done",
        trip: await getJson<Trip>(`travel/${done.threadId}`),
      };
    // 기록에 이 여행이 아예 없으면 세션이 사라졌는지 확인한다. 사라졌다면 404가 난다.
    if (threadId && !config.history.some((h) => h.threadId === threadId))
      await getJson<Trip>(`travel/${threadId}`);
    if (config.busy === undefined) return { state: "unknown" };
    return { state: config.busy ? "running" : "failed" };
  }

  /** 끝났거나 실패한 것이 확인될 때까지 기다린다. */
  async function waitForResult(
    pending: Pending,
    isCurrent: () => boolean,
  ): Promise<Check> {
    const deadline = Date.now() + recovery.limitMs;
    while (isCurrent()) {
      // PC나 탭이 멈췄다 깨어나 한도를 넘겼어도, 그사이 끝난 결과를 한 번은 확인한다.
      const last = Date.now() >= deadline;
      try {
        const result = await check(pending);
        if (result.state === "done" || result.state === "failed") return result;
      } catch (e) {
        // 네트워크가 돌아올 때까지는 계속 확인하고, 세션이나 로그인이 사라졌으면 멈춘다.
        if (isLost(e) || e instanceof LoginRequiredError) throw e;
      }
      if (last) break;
      await sleep(recovery.intervalMs);
    }
    return { state: "unknown" };
  }

  async function execute(request: TripRequest, unresolved?: Pending) {
    // 서버는 세션마다 한 요청만 처리하므로 화면에서도 중복 실행을 막는다.
    if (get().run.status === "streaming") return;
    const mine = ++ticket;
    const isCurrent = () => ticket === mine;
    const sender = owner;
    const sameOwner = () => owner === sender;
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
      if (!sameOwner()) return;
      set(({ trip: before, run, messages, chatText }) => ({
        trip,
        // 다른 여행으로 바뀌면 앞 여행에 쓰던 글은 맞지 않는다.
        chatText: before?.threadId === trip.threadId ? chatText : "",
        openError: null,
        tripDeleted: false,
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
      // 앞 실행 뒤에 보낸 요청에는 이번 결과가 없을 수 있어 나눠 쓰지 않는다.
      configRequest = null;
      return get().loadConfig();
    }
    async function fail(e: unknown, pending?: Pending) {
      if (!sameOwner()) return;
      const threadLost = isEdit(request) && isLost(e);
      patchRun({
        status: "error",
        recovering: false,
        threadLost,
        pending: threadLost ? undefined : pending,
        error: threadLost ? lostThread : errorMessage(e),
      });
      // 세션이 만료됐다면 새 세션을 먼저 받아 두어야 새 요청이 통한다.
      if (e instanceof ApiError && e.status === 401 && isLost(e))
        await get().loadConfig();
    }

    function settle(result: Check, target: Pending) {
      if (!isCurrent()) return;
      if (result.state === "done") return finish(result.trip);
      if (result.state !== "failed")
        return fail(new Error(unknownResult), target);
      // 실패한 실행은 바로 다시 보내도 된다. runId가 없으면 요청이 늦게 닿을 수 있어 단서를 남긴다.
      return target.runId
        ? fail(new Error(failedRun))
        : fail(new Error(notProcessed), target);
    }
    function cannotCheck(e: unknown, target: Pending) {
      if (isCurrent())
        return fail(
          isLost(e) || e instanceof LoginRequiredError
            ? e
            : new Error(unknownResult),
          target,
        );
    }

    // 결과를 모르는 요청은 이미 반영됐을 수 있으므로 보내기 전에 먼저 확인한다.
    if (unresolved) {
      try {
        const result = await check(unresolved);
        if (!isCurrent()) return;
        if (result.state === "done") return finish(result.trip);
        if (result.state === "running")
          return settle(await waitForResult(unresolved, isCurrent), unresolved);
      } catch (e) {
        return cannotCheck(e, unresolved);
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
        if (!sameOwner()) return;
        pending.runId = log.runId;
        patchRun({
          logs: upsertLog(get().run.logs, log),
          lastEventAt: Date.now(),
        });
      });
      return finish(trip);
    } catch (e) {
      // 이번 요청은 처리되지 않았지만, 앞서 끊긴 요청의 단서는 로그인한 뒤에도 필요하다.
      if (e instanceof LoginRequiredError) return fail(e, unresolved);
      // 다시 보냈는데 409라면 처음 요청이 아직 실행 중이라는 뜻이다.
      const stillRunning =
        unresolved && e instanceof ApiError && e.status === 409;
      if (!stillRunning && !(e instanceof DisconnectedError)) return fail(e);
      const target = stillRunning ? unresolved : pending;
      // 새 일정은 runId 없이는 내 결과인지 알 수 없다. 수정은 여행 ID로 찾을 수 있다.
      if (!target.runId && !target.threadId) return fail(e);
      patchRun({
        recovering: true,
        disconnectedAt: Date.now(),
        pending: target,
      });
      try {
        let result: Check = { state: "running" };
        // runId도 받지 못했다면 서버에 닿지 않았을 수 있어 실행 중일 때만 더 기다린다.
        if (!target.runId && !stillRunning) result = await check(target);
        if (result.state === "running")
          result = await waitForResult(target, isCurrent);
        return settle(result, target);
      } catch (error) {
        return cannotCheck(error, target);
      }
    }
  }

  /** 서버에서 사라진 여행을 화면에서도 치운다. */
  function forget(threadId: string) {
    if (opening === threadId) ticket++;
    set(({ config, trip, run }) => {
      const viewing = trip?.threadId === threadId;
      // 새 일정을 만드는 중이거나 실패했다면 그 진행과 오류는 지운 일정과 관계없다.
      const keepRun =
        run.request?.path === "travel/generate" && run.status !== "success";
      return {
        config: config && {
          ...config,
          history: config.history.filter((h) => h.threadId !== threadId),
        },
        ...(viewing && {
          trip: null,
          tripDeleted: true,
          messages: [],
          chatText: "",
          run: keepRun ? run : { status: "idle", logs: [] },
        }),
      };
    });
  }

  return {
    config: null,
    configError: null,
    ...personal,
    places: [],
    placesError: null,
    loginRequired: false,

    async loadConfig() {
      const { order, response } = fetchConfig();
      try {
        accept(await response, order);
      } catch (e) {
        if (order < configShown) return;
        configShown = order;
        // 로그인이 필요한 것은 설정 오류가 아니라 로그인 안내로 알린다.
        set({
          configError: e instanceof LoginRequiredError ? null : errorMessage(e),
        });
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

    setChatText: (chatText) => set({ chatText }),

    async login(id, password) {
      const user = await postLogin(id, password);
      // 앞 사람의 일정이 잠깐이라도 보이지 않도록 설정을 받기 전에 비운다.
      if ((get().config?.user ?? user) !== user) {
        clearPersonal();
        set({ config: null });
      }
      set({ loginRequired: false, openError: null, placesError: null });
      // 로그인하기 전에 보낸 설정 요청의 401이나 앞 사람의 목록을 받지 않는다.
      dropSentConfigs();
      await get().loadConfig();
    },

    async logout() {
      try {
        await postJson("logout");
      } catch (e) {
        // 이미 만료되었다면 로그아웃된 것과 같다.
        if (!(e instanceof LoginRequiredError)) return errorMessage(e);
      }
      clearPersonal();
      dropSentConfigs();
      set({ config: null, configError: null, loginRequired: false });
      return null;
    },

    dismissLogin: () => set({ loginRequired: false }),

    generate: () =>
      execute({
        path: "travel/generate",
        body: get().draft,
        label: "새 일정 만들기",
      }),

    async revise(action, { message = "", place }) {
      const { trip, run } = get();
      if (!trip || run.status === "streaming" || deleting === trip.threadId)
        return;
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
      const { trip, run } = get();
      const { request, pending, threadLost } = run;
      if (request && isEdit(request) && deleting === trip?.threadId) return;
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
      opening = threadId;
      try {
        const trip = await getJson<Trip>(`travel/${threadId}`);
        if (ticket !== mine) return;
        set({
          trip,
          draft: trip.preferences,
          openError: null,
          tripDeleted: false,
          run: { status: "idle", logs: [] },
          messages: [{ role: "assistant", text: trip.finalResponse }],
          chatText: "",
        });
      } catch (e) {
        if (ticket === mine) set({ openError: errorMessage(e) });
      } finally {
        if (ticket === mine) opening = null;
      }
    },

    async deleteThread(threadId) {
      if (get().run.status === "streaming" || deleting) return deleteBusy;
      deleting = threadId;
      try {
        await deleteJson(`travel/${threadId}`);
        // 지우기 전 목록이 담겼을 응답은 버리고, 그 안의 다른 새 소식은 다시 받는다.
        const dropped = !!configRequest;
        dropSentConfigs();
        forget(threadId);
        // 저장하지 못했던 일정을 지웠으면 그 안내도 사라져야 한다.
        if (dropped || get().config?.storageWarnings?.length)
          await freshConfig().catch(() => null);
        return null;
      } catch (e) {
        const status = e instanceof ApiError ? e.status : undefined;
        if (status === 409) return deleteBusy;
        if (e instanceof LoginRequiredError) return errorMessage(e);
        if (status === 401) {
          // 세션이 없어 지우지 못한 것이다. 새 세션의 빈 목록을 삭제로 오해하지 않는다.
          await get().loadConfig();
          return errorMessage(e);
        }
        // 응답을 못 받았거나 이미 없다고 하면, 정말 사라졌는지 새 목록으로 확인한다.
        if (status !== 0 && status !== 404) return errorMessage(e);
        try {
          const config = await freshConfig();
          if (config.history.some((h) => h.threadId === threadId))
            return errorMessage(e);
          forget(threadId);
          return null;
        } catch {
          return errorMessage(e);
        }
      } finally {
        deleting = null;
      }
    },
  };
});
