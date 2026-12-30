import {
  days,
  type Budget,
  type Category,
  type Draft,
  type SearchResult,
} from "@/types";
import { config } from "@/lib/config";
import { budget, closedOn, schedule, validate } from "@/lib/engine";
import { places } from "@/lib/rag";
import {
  prompt,
  structured,
  structuredWithTools,
  toolLoop,
  type Recorder,
} from "@/lib/ai/models";
import {
  parsePrompt,
  planPrompt,
  retrievePrompt,
  revisePrompt,
} from "@/lib/ai/prompts";
import {
  emptyPatch,
  itineraryPlan,
  requestPatch,
  revisionPlan,
} from "@/lib/ai/schemas";
import { callTool, createTools, describe, type ToolEnv } from "@/lib/tools";
import { interpretLocally } from "./interpret";
import type { NodeResult } from "./logging";
import { planInput, planLocally, styleTargets } from "./planner";
import { applyPatch, categoriesNeeded, settleNamed } from "./request";
import {
  closedDaysOf,
  daysOfError,
  isPartialEdit,
  matchesWanted,
  minimumBudget,
  missingInterests,
  validateConstraints,
} from "./rules";
import {
  dayNumbers,
  emptySearch,
  unique,
  type Committed,
  type State,
  type Strategy,
  type Update,
} from "./state";

const won = (n: number) => n.toLocaleString("ko-KR") + "원";
const graphActor = () => (config().mock ? "graph:mock" : "graph");
function toolEnv(state: State): ToolEnv {
  return {
    preferences: state.preferences,
    exclude: unique([
      ...state.constraints.excluded,
      ...(state.strategy?.exclude ?? []),
    ]).filter((id) => !state.locks.includes(id)),
    known: new Map(state.context.map((place) => [place.id, place])),
    results: [],
  };
}

/** 1. 요청을 조건으로 바꾼다. 버튼 동작은 해석할 문장이 없어 규칙으로 처리한다. */
export async function parseRequest(
  state: State,
  recorder: Recorder,
): Promise<NodeResult> {
  const { input } = state;
  const generating = "preferences" in input;
  const base = generating ? null : state.committed;
  if (!generating && !base)
    throw new Error("이 대화에 저장된 여행이 없습니다.");
  const start = generating ? input.preferences : base!.preferences;
  const scope = {
    dayCount: days(start),
    itinerary: (base?.itinerary ?? []).map((d) => ({
      day: d.day,
      places: d.visits.map((v) => v.place),
    })),
  };
  const text = generating ? start.notes : input.message;
  const target = generating
    ? undefined
    : scope.itinerary
        .flatMap((d) => d.places)
        .find((place) => place.id === input.placeId);
  const action = generating ? "generate" : input.action;
  const needsLanguage =
    // 메모가 없으면 조건이 달라질 수 없으므로 불가능한 예산은 해석 없이 바로 알린다.
    (action === "generate" &&
      (!!text.trim() || minimumBudget(start).remaining >= 0)) ||
    action === "chat" ||
    (action === "replace" && !!text.trim());

  let patch = emptyPatch();
  if (needsLanguage && config().mock)
    patch = interpretLocally(text, scope, start.adults + start.children);
  else if (needsLanguage)
    patch = await structured(
      generating ? "parse" : "chat",
      "travel_request",
      requestPatch,
      prompt(parsePrompt, {
        action,
        text,
        dayCount: scope.dayCount,
        targetPlaceId: target?.id ?? null,
        preferences: { ...start, notes: undefined },
        itinerary: scope.itinerary.map((d) => ({
          day: d.day,
          places: d.places.map(({ id, name, category, tags }) => ({
            id,
            name,
            category,
            tags,
          })),
        })),
      }),
      recorder,
    );
  if (!generating && action !== "chat") {
    // 버튼은 지정한 장소에만 작용한다. 교체 문장에서는 교체 조건만 사용한다.
    const { replacement } = patch;
    patch = emptyPatch();
    if (!target) patch.unresolved.push("현재 일정에 없는 장소입니다.");
    else if (action === "delete") patch.removePlaceIds = [target.id];
    else if (action === "replace") {
      patch.replacePlaceIds = [target.id];
      patch.replacement = replacement;
    } else if (action === "lock") patch.keepPlaceIds = [target.id];
  }
  const applied = applyPatch(base, start, patch);
  if (action === "unlock")
    Object.assign(applied, {
      locks: applied.locks!.filter((id) => id !== target?.id),
      applied: !!target,
    });
  const labels = {
    lock: "고정",
    unlock: "고정 해제",
    delete: "삭제",
    replace: "교체",
  };
  const userRequest =
    action === "generate" || action === "chat"
      ? text
      : `${labels[action]}: ${target?.name ?? "알 수 없는 장소"}${text.trim() ? " · " + text : ""}`;
  const update: Update = {
    // 이전 실행이 중간에 실패했더라도 모든 작업 값을 확정본에서 다시 시작한다.
    committed: base,
    draft: [],
    hotel: null,
    ...applied,
    userRequest,
    search: base?.search ?? emptySearch,
    context: base?.context ?? [],
    itinerary: [],
    scheduleErrors: [],
    budget: null,
    validationErrors: [],
    isValid: false,
    retryCount: 0,
    strategy: null,
    finalResponse: "",
  };
  update.partial = isPartialEdit({
    committed: base,
    preferences: applied.preferences!,
    editDays: applied.editDays!,
  });
  const minimum = minimumBudget(applied.preferences!);
  const impossible = minimum.remaining < 0;
  if (impossible) {
    // 여기서 끝나는 실행도 화면에 보여 줄 값이 필요하다. 있던 방문지는 새 조건으로 다시 계산한다.
    const itinerary = applied.draft?.length
      ? schedule(
          applied.preferences!,
          applied.draft,
          update.context!,
          applied.hotel ?? undefined,
          places,
        ).itinerary
      : [];
    update.itinerary = itinerary;
    update.budget = itinerary.length
      ? budget(applied.preferences!, itinerary, applied.hotel ?? undefined)
      : minimum;
    update.validationErrors = [
      `예산 초과 ${-minimum.remaining}원 (교통비, 가장 저렴한 숙소, 기타 비용만 더한 최소 비용 기준)`,
    ];
  }
  return {
    update,
    output: {
      patch,
      constraints: applied.constraints,
      editDays: applied.editDays,
      notices: applied.notices,
      minimumCost: minimum.total,
    },
    warning: impossible || !!applied.notices?.length,
    message: impossible
      ? `최소 비용 ${won(minimum.total)}이 예산을 넘어 계획을 시작하지 않습니다.`
      : needsLanguage
        ? config().mock
          ? "Mock 규칙으로 요청 조건을 해석했습니다."
          : "AI가 요청 조건을 구조화했습니다."
        : "버튼 요청을 조건 변경으로 옮겼습니다.",
  };
}

type SearchCall = {
  name: "searchPlaces" | "searchRestaurants";
  category: Category;
  args: { query: string } & Record<string, unknown>;
  /** 결과에 이 소재의 장소가 있어야 검색이 끝난 것으로 본다. */
  keyword?: string | null;
};
/** 현재 조건과 재조정 전략에 필요한 검색 목록 */
function searchCalls(state: State): SearchCall[] {
  const { preferences: p, constraints: c, strategy, replacements } = state;
  const common = {
    ...(c.lowCost || strategy?.preferFree ? { preferFree: true } : {}),
    ...(strategy?.widerSearch ? { topK: 50, threshold: 0 } : {}),
  };
  const words: Record<Category, string> = {
    attraction: "관광지 명소",
    indoor: "실내 박물관 미술관 전시",
    activity: "체험 액티비티",
    restaurant: "맛집 식당",
    cafe: "카페 디저트",
    hotel: "숙소 " + p.accommodation,
  };
  const call = (
    category: Category,
    extra = "",
    flags: Record<string, unknown> = {},
  ): SearchCall => ({
    name: category === "restaurant" ? "searchRestaurants" : "searchPlaces",
    category,
    args: {
      query: [
        "제주",
        words[category],
        extra,
        category === "hotel" ? "" : p.interests.join(" "),
        strategy?.query ?? "",
      ]
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
      ...(category === "restaurant" ? {} : { category }),
      ...common,
      ...flags,
    },
  });
  const calls = [
    ...categoriesNeeded(p, c).map((category) => call(category)),
    ...c.wanted
      .filter((w) => w.keyword)
      .map(({ category, keyword }) => ({
        ...call(category, keyword!),
        keyword,
      })),
  ];
  if (needsHotel(state) && (!state.hotel || (strategy && !state.partial)))
    calls.push(call("hotel"));
  if (c.indoorDays.length)
    for (const category of ["indoor", "restaurant", "cafe"] as const)
      calls.push(call(category, "실내", { indoorOnly: true }));
  if (c.rainDays.length)
    for (const category of ["indoor", "restaurant", "attraction"] as const)
      calls.push(call(category, "우천", { rainOnly: true }));
  for (const r of replacements)
    calls.push({
      ...call(r.category, r.keyword ?? "", {
        ...(r.indoor ? { indoorOnly: true } : {}),
        ...(r.maxCost !== null ? { preferFree: true } : {}),
      }),
      keyword: r.keyword,
    });
  return [...new Map(calls.map((v) => [JSON.stringify(v), v])).values()];
}
function needsHotel({ preferences: p }: State) {
  return !p.hotelBooked && days(p) > 1;
}
function mergeSearch(results: SearchResult[]): SearchResult {
  const best = (key: "raw" | "hits") => {
    const found = new Map<string, SearchResult["hits"][number]>();
    for (const hit of results.flatMap((r) => r[key])) {
      const old = found.get(hit.place.id);
      if (!old || hit.score > old.score) found.set(hit.place.id, hit);
    }
    return [...found.values()].sort((a, b) => b.score - a.score);
  };
  return {
    query: unique(results.map((r) => r.query).filter(Boolean)).join(" | "),
    queries: unique(results.flatMap((r) => r.queries)),
    raw: best("raw"),
    hits: best("hits"),
    cacheHits: results.reduce((n, r) => n + r.cacheHits, 0),
    embedded: results.reduce((n, r) => n + r.embedded, 0),
    model: results.at(-1)?.model ?? "",
  };
}
/** 2. 실제 모드는 모델이 도구로 검색하고, 빠진 종류만 그래프가 보충한다. */
export async function retrievePlaces(
  state: State,
  recorder: Recorder,
): Promise<NodeResult> {
  if (!state.needsPlanning)
    return {
      update: {},
      output: { reused: state.search.hits.length },
      message: "새 장소가 필요 없어 이전 검색 결과를 재사용합니다.",
    };
  const env = toolEnv(state);
  const tools = createTools(env);
  const calls = searchCalls(state);
  if (!config().mock)
    await toolLoop(
      "planner",
      prompt(retrievePrompt, {
        request: state.userRequest,
        preferences: state.preferences,
        constraints: state.constraints,
        strategy: state.strategy,
        previousErrors: state.validationErrors,
        needs: calls.map(({ name, args }) => ({ tool: name, ...args })),
      }),
      tools,
      recorder,
      { rounds: 3, requireFirst: true },
    );
  const flags = ["indoorOnly", "rainOnly"] as const;
  function found({ category, args, keyword = null }: SearchCall) {
    return env.results
      .flatMap((r) => r.hits.map((h) => h.place))
      .filter(
        (place) =>
          matchesWanted(place, { category, keyword }) &&
          (!args[flags[0]] || place.indoor) &&
          (!args[flags[1]] || place.rainAvailable),
      );
  }
  const p = state.preferences;
  /** 찾은 곳이 모두 같은 요일에 쉬면 그날 갈 곳이 없으므로 여행하는 날마다 확인한다. */
  function covered(c: SearchCall) {
    const list = found(c);
    return dayNumbers(p).every((day) =>
      list.some((place) => !closedDaysOf(place, p).includes(day)),
    );
  }
  const direct = config().mock ? calls : calls.filter((c) => !covered(c));
  await Promise.all(
    direct.map((c) =>
      callTool(tools, c.name, c.args, graphActor(), recorder.tool),
    ),
  );
  // 유사도 기준에 모두 걸러진 종류는 기준을 낮춰 한 번 더 찾는다.
  // 휴무 때문에 모자라면 여행 중 쉬는 곳을 빼고 찾는다.
  const alwaysOpen = createTools({
    ...env,
    exclude: [
      ...env.exclude,
      ...places
        .filter((place) => closedDaysOf(place, p).length)
        .map((place) => place.id),
    ],
  });
  const missing = calls.filter((c) => !covered(c));
  await Promise.all(
    missing.map((c) =>
      callTool(
        found(c).length ? alwaysOpen : tools,
        c.name,
        { ...c.args, threshold: 0, topK: 50 },
        graphActor(),
        recorder.tool,
      ),
    ),
  );
  const search = mergeSearch(
    state.retryCount ? [state.search, ...env.results] : env.results,
  );
  const empty = unique(
    calls.filter((c) => !found(c).length).map((c) => c.keyword ?? c.category),
  );
  return {
    update: { search },
    output: { hits: search.hits, queries: search.queries, empty },
    warning: empty.length > 0,
    message: `장소 ${search.hits.length}곳을 찾았습니다.${empty.length ? ` 결과 없는 종류: ${empty.join(", ")}` : ""}`,
  };
}

/** 사용자가 콕 집어 말한 소재. 후보에서 밀려나지 않게 하고 모델에도 표시해 준다. */
function requestedThemes({ constraints, replacements }: State) {
  return [...constraints.wanted, ...replacements].filter((w) => w.keyword);
}
/** 종류·소재마다 LLM에 보여 줄 후보 수. 장소 자료가 커져도 입력 길이가 늘지 않게 한다. */
const candidateLimit = 12;
/** 3. 검색 점수로 종류별 후보를 추려 계획에 쓸 문맥을 만든다. */
export async function rankPlaces(state: State): Promise<NodeResult> {
  if (!state.needsPlanning)
    return {
      update: {},
      output: { context: state.context.length },
      message: "기존 후보 문맥을 유지합니다.",
    };
  const { constraints: c, locks, strategy } = state;
  const excluded = [...c.excluded, ...(strategy?.exclude ?? [])].filter(
    (id) => !locks.includes(id),
  );
  const usedIds = new Set([
    ...state.draft.flatMap((d) => d.visits.map((v) => v.placeId)),
    ...(state.hotel ? [state.hotel.id] : []),
  ]);
  const used = state.context.filter((place) => usedIds.has(place.id));
  const themes = requestedThemes(state);
  const perCategory = new Map<string, number>();
  /** 이 묶음에 자리가 있으면 넣는다. 여행 중 쉬는 곳은 절반까지만 넣어 매일 갈 곳을 남긴다. */
  function take(key: string, rests: boolean) {
    const n = perCategory.get(key) ?? 0;
    const resting = perCategory.get(key + "/휴무") ?? 0;
    if (n >= candidateLimit || (rests && resting >= candidateLimit / 2))
      return false;
    perCategory.set(key, n + 1);
    if (rests) perCategory.set(key + "/휴무", resting + 1);
    return true;
  }
  const ranked = state.search.hits
    .map((h) => h.place)
    .filter((place) => {
      if (excluded.includes(place.id)) return false;
      // 실내와 야외를 따로 세어 실내 조건에서도 후보가 남게 한다.
      const rests = closedDaysOf(place, state.preferences).length > 0;
      const inCategory = take(place.category + place.indoor, rests);
      // 장소가 많으면 "흑돼지"처럼 흔한 소재도 후보를 크게 늘리므로 소재마다 따로 제한한다.
      const inTheme = themes.filter(
        (w) =>
          matchesWanted(place, w) &&
          take(`${w.keyword}/${w.category}/${place.indoor}`, rests),
      ).length;
      return inCategory || inTheme > 0;
    });
  const context = [
    ...new Map([...ranked, ...used].map((place) => [place.id, place])).values(),
  ];
  return {
    update: { context },
    output: { context, preserved: used.length },
    message: `후보 ${context.length}곳으로 문맥을 구성했습니다.`,
  };
}

/** 4. 방문 순서와 이유만 정한다. 변경 대상이 아닌 날은 어떤 모드에서도 보존한다. */
export async function generateItinerary(
  state: State,
  recorder: Recorder,
): Promise<NodeResult> {
  if (!state.needsPlanning)
    return {
      update: {},
      output: { draft: state.draft },
      message: "방문 순서를 바꾸지 않고 기존 일정을 유지합니다.",
    };
  if (config().mock) {
    const update = planLocally(planInput(state));
    return {
      update,
      output: update,
      message: "Mock 규칙 플래너가 방문 순서를 정했습니다.",
    };
  }
  const { preferences: p, constraints, context, strategy } = state;
  const themes = requestedThemes(state);
  const tools = createTools(toolEnv(state)).filter(
    (t) => !t.name.startsWith("search"),
  );
  const plan = await structuredWithTools(
    "planner",
    "itinerary_plan",
    itineraryPlan,
    prompt(planPrompt, {
      request: state.userRequest,
      preferences: p,
      dayCount: days(p),
      constraints,
      replacements: state.replacements,
      locks: state.locks,
      editDays: state.editDays,
      visitTarget: constraints.maxVisitsPerDay ?? styleTargets[p.travelStyle],
      needHotel: needsHotel(state),
      hotelFixed: state.partial,
      current: state.draft,
      currentHotelId: state.hotel?.id ?? null,
      strategy,
      previousErrors: state.validationErrors,
      candidates: context.map((place) => {
        const matches = unique(
          themes.filter((w) => matchesWanted(place, w)).map((w) => w.keyword),
        );
        const closedDays = closedDaysOf(place, p);
        return {
          ...describe(place, p),
          ...(matches.length && { matches }),
          ...(closedDays.length && { closedDays }),
        };
      }),
    }),
    tools,
    recorder,
    3,
  );
  const draft: Draft[] = dayNumbers(p).map((day) => {
    const current = state.draft.find((d) => d.day === day);
    if (current && !state.editDays.includes(day)) return current;
    return {
      day,
      visits: plan.days.filter((d) => d.day === day).flatMap((d) => d.visits),
    };
  });
  // 검색되지 않은 숙소 ID는 받아들이지 않으며, 그 결과인 "숙소 누락"은 검증에서 드러난다.
  const chosen = context.find(
    (place) => place.id === plan.hotelId && place.category === "hotel",
  );
  const keepHotel =
    state.hotel &&
    (state.partial || (!strategy?.preferFree && !constraints.lowCost));
  const hotel = !needsHotel(state)
    ? null
    : keepHotel
      ? state.hotel
      : (chosen ?? null);
  return {
    update: { draft, hotel },
    output: { plan, draft, hotel },
    message: "AI가 후보 ID로 방문 순서와 이유를 정했습니다.",
  };
}

/** 5. 시각은 engine이 계산하고 영업시간은 도구로 확인해 기록한다. */
export async function buildSchedule(
  state: State,
  recorder: Recorder,
): Promise<NodeResult> {
  const { itinerary, errors } = schedule(
    state.preferences,
    state.draft,
    state.context,
    state.hotel ?? undefined,
    places,
  );
  const tools = createTools(toolEnv(state));
  const checks = await Promise.all(
    itinerary
      .flatMap((d) => d.visits)
      // 자정을 넘긴 시각은 아래 검증 노드가 종료 시간 초과로 처리한다.
      .map((v) =>
        callTool<{ open: boolean }>(
          tools,
          "checkOpeningHours",
          { placeId: v.place.id, arrival: v.arrival, departure: v.departure },
          graphActor(),
          recorder.tool,
        ),
      ),
  );
  const blocked = errors.filter((e) => e.startsWith("검색 외"));
  const estimates = errors.filter((e) => !blocked.includes(e));
  const visited = itinerary.flatMap((d) =>
    d.visits.map((v) => closedOn(v.place, d.date)),
  );
  const closed = checks.filter((c, i) => !c.open || visited[i]).length;
  return {
    update: {
      itinerary,
      scheduleErrors: blocked,
      notices: unique([...state.notices, ...estimates]),
    },
    output: { itinerary, blocked, estimates, closed },
    warning: blocked.length > 0 || closed > 0,
    message: `이동과 체류 시간을 계산했습니다.${closed ? ` 영업시간·휴무 문제 ${closed}건` : ""}`,
  };
}

/** 6. 비용은 예산 도구로 계산한다. */
export async function calculateBudget(
  state: State,
  recorder: Recorder,
): Promise<NodeResult> {
  const summary = await callTool<Budget>(
    createTools(toolEnv(state)),
    "calculateTravelBudget",
    {
      hotelId: state.hotel?.id ?? null,
      days: state.itinerary.map((d) => ({
        day: d.day,
        placeIds: d.visits.map((v) => v.place.id),
      })),
    },
    graphActor(),
    recorder.tool,
  );
  return {
    update: { budget: summary },
    output: summary,
    warning: summary.remaining < 0,
    message:
      summary.remaining < 0
        ? `예산을 ${won(-summary.remaining)} 초과했습니다.`
        : `총 ${won(summary.total)}, ${won(summary.remaining)} 남습니다.`,
  };
}

/** 7. 모델의 판단이 아닌 계산 결과로 합격 여부를 정한다. */
export async function validateItinerary(state: State): Promise<NodeResult> {
  const errors = unique([
    ...state.scheduleErrors,
    ...validate(
      state.preferences,
      state.itinerary,
      state.budget!,
      state.context,
      state.locks,
      state.hotel ?? undefined,
      state.committed?.itinerary,
    ),
    ...validateConstraints(state),
  ]);
  return {
    update: { validationErrors: errors, isValid: !errors.length },
    output: { isValid: !errors.length, errors },
    warning: errors.length > 0,
    message: errors.length
      ? `검증 문제 ${errors.length}건을 발견했습니다.`
      : "모든 검증을 통과했습니다.",
  };
}

const causes: [string, RegExp][] = [
  ["budget", /^예산 초과/],
  ["time", /영업시간|휴무일|시간 중복|이동 시간|종료 시간|여유 시간/],
  ["missing", /부족 (관광지|음식점|카페|체험|실내 명소)|방문지 없음|숙소/],
  ["source", /^검색 외/],
  ["lock", /^고정/],
  ["condition", /조건\(|방문 수|요청 외|중복 방문/],
];
/** 실패 원인별 기본 전략. 실제 모드의 모델 제안은 여기에 더해질 뿐 약화시키지 못한다. */
function baseStrategy(state: State): Strategy {
  const { validationErrors: errors, itinerary, locks, partial } = state;
  const found = causes
    .filter(([, pattern]) => errors.some((e) => pattern.test(e)))
    .map(([name]) => name);
  const has = (cause: string) => found.includes(cause);
  const closed = itinerary
    .flatMap((d) => d.visits)
    .filter(
      (v) =>
        errors.includes("영업시간 위반 " + v.place.name) ||
        // 휴무일은 다른 날로 옮기면 해결되므로 한 번 더 어겼을 때만 뺀다.
        (state.retryCount > 0 &&
          errors.includes("휴무일 방문 " + v.place.name)),
    )
    .map((v) => v.place.id);
  const notes: Record<string, string> = {
    budget: partial
      ? "숙소는 그대로 두고 바꾸는 날의 무료·저비용 장소를 다시 검색"
      : "무료·저비용 장소와 저렴한 숙소를 다시 검색",
    time: "시간이 맞지 않는 방문지를 줄이거나 제외",
    missing: "검색 범위를 넓혀 부족한 장소를 보충",
    source: "검색 결과에 있는 장소만 사용",
    lock: "고정 장소를 원래 날짜로 복원",
    condition: "요청 조건에 맞는 장소로 교체",
  };
  return {
    causes: found,
    preferFree: has("budget") || !!state.strategy?.preferFree,
    dropVisits: has("budget") && state.retryCount >= 1,
    widerSearch: has("missing") || !!state.strategy?.widerSearch,
    exclude: unique([...(state.strategy?.exclude ?? []), ...closed]).filter(
      (id) => !locks.includes(id),
    ),
    query: has("budget") ? "무료 저비용 가성비" : "",
    explanation: found.map((c) => notes[c]).join(", "),
  };
}
/** 8. 실패 원인을 전략과 변경 가능한 일차로 바꾼 뒤 재검색으로 돌려보낸다. */
export async function reviseItinerary(
  state: State,
  recorder: Recorder,
): Promise<NodeResult> {
  const { validationErrors: errors, itinerary, locks, partial } = state;
  const strategy = baseStrategy(state);
  if (!config().mock) {
    const advice = await structured(
      "revision",
      "revision_plan",
      revisionPlan,
      prompt(revisePrompt, {
        errors,
        attempt: state.retryCount + 1,
        preferences: state.preferences,
        constraints: state.constraints,
        locks,
        editDays: state.editDays,
        hotelFixed: partial,
        budget: state.budget,
        hotel: state.hotel && describe(state.hotel, state.preferences),
        itinerary: itinerary.map((d) => ({
          day: d.day,
          endArrival: d.endArrival,
          visits: d.visits.map((v) => ({
            id: v.place.id,
            name: v.place.name,
            arrival: v.arrival,
            departure: v.departure,
            travelMinutes: v.travelMinutes,
            cost: v.cost,
          })),
        })),
      }),
      recorder,
    );
    // 숙소를 바꿀 수 없는 요청에서 숙소를 고른 방침은 실제로 하지 않을 일이므로 설명도 쓰지 않는다.
    const badHotel = partial && advice.strategies.includes("cheaper_hotel");
    const picks = advice.strategies.filter(
      (s) => !badHotel || s !== "cheaper_hotel",
    );
    strategy.preferFree ||=
      picks.includes("cheaper_places") || picks.includes("cheaper_hotel");
    strategy.dropVisits ||= picks.includes("fewer_visits");
    strategy.widerSearch ||= picks.includes("wider_search");
    const visited = itinerary.flatMap((d) => d.visits.map((v) => v.place.id));
    if (picks.includes("exclude_places"))
      strategy.exclude = unique([
        ...strategy.exclude,
        ...advice.excludePlaceIds.filter(
          (id) => visited.includes(id) && !locks.includes(id),
        ),
      ]);
    strategy.query = advice.query || strategy.query;
    if (!badHotel)
      strategy.explanation = advice.explanation || strategy.explanation;
  }
  // 일부 날만 바꾸는 요청은 그 안에서 해결한다. 날을 정하지 않은 추가 요청이 그 날에
  // 들어가지 않을 때만 다른 날에도 넣어 본다. 예산 때문이면 다른 날을 건드리지 않는다.
  const overBudget =
    strategy.causes.includes("budget") ||
    !!state.strategy?.causes.includes("budget");
  const wholeTrip = errors.some((e) =>
    partial
      ? !overBudget && /^요청 장소 부족/.test(e)
      : /^예산 초과|^고정/.test(e) ||
        (!/숙소/.test(e) && !daysOfError(e, itinerary).length),
  );
  const editDays = wholeTrip
    ? dayNumbers(state.preferences)
    : partial
      ? state.editDays
      : unique([
          ...state.editDays,
          ...errors.flatMap((e) => daysOfError(e, itinerary)),
        ]).sort();
  return {
    update: {
      retryCount: state.retryCount + 1,
      strategy,
      editDays,
      needsPlanning: true,
      // 시간·예산 실패 뒤에는 줄어든 방문 수를 다시 늘리지 않는다.
      targets: strategy.causes.every((c) => c === "missing")
        ? state.targets
        : {},
    },
    output: { strategy, editDays },
    message: `재조정 ${state.retryCount + 1}회: ${strategy.explanation}`,
  };
}

function changes(before: Committed, state: State) {
  const names = (list: Committed["itinerary"]) =>
    new Map(
      list.flatMap((d) => d.visits.map((v) => [v.place.id, v.place.name])),
    );
  const old = names(before.itinerary);
  const now = names(state.itinerary);
  const added = [...now].filter(([id]) => !old.has(id)).map(([, name]) => name);
  const removed = [...old]
    .filter(([id]) => !now.has(id))
    .map(([, name]) => name);
  const lines = [
    added.length ? "추가: " + added.join(", ") : "",
    removed.length ? "제외: " + removed.join(", ") : "",
    before.hotel?.id !== state.hotel?.id && state.hotel
      ? "숙소 변경: " + state.hotel.name
      : "",
    before.budget.total !== state.budget!.total
      ? `비용: ${won(before.budget.total)} → ${won(state.budget!.total)}`
      : "",
  ].filter(Boolean);
  return lines.length ? lines : ["방문지와 비용은 그대로입니다."];
}
function commit(state: State): Committed {
  return {
    preferences: state.preferences,
    constraints: state.constraints,
    locks: state.locks,
    search: state.search,
    context: state.context,
    itinerary: state.itinerary,
    hotel: state.hotel,
    budget: state.budget!,
    isValid: state.isValid,
  };
}
/** 9. 검증을 통과한 일정만 확정한다. */
export async function finalizeItinerary(state: State): Promise<NodeResult> {
  const { preferences: p, committed: before, budget } = state;
  const last = state.itinerary.at(-1)!;
  const settled = settleNamed(
    state.notices,
    state.itinerary.flatMap((d) => d.visits.map((v) => v.place)),
    state.userRequest,
  );
  const notices = [...settled, ...missingInterests(state)];
  const revised = before?.itinerary.some((d) => d.visits.length);
  const finalResponse = [
    revised
      ? state.applied || settled.length < state.notices.length
        ? "요청을 반영해 일정을 확인했습니다."
        : "요청에서 반영할 수 있는 조건을 찾지 못했습니다."
      : `${days(p) - 1}박 ${days(p)}일 제주 일정을 만들었습니다.`,
    ...(revised ? changes(before!, state) : []),
    `예상 비용 ${won(budget!.total)}, 남는 예산 ${won(budget!.remaining)}.`,
    `마지막 날 ${last.endArrival}에 ${p.endLocation} 도착 (${p.departure} 출발 기준, 여유 ${p.buffer}분).`,
    ...notices,
  ].join("\n");
  return {
    update: { notices, finalResponse, committed: commit(state) },
    output: { finalResponse, notices },
    message: "검증된 일정을 확정했습니다.",
  };
}
/** 10. 해결하지 못한 문제를 알리고, 이전에 유효한 일정이 있으면 그대로 지킨다. */
export async function requestUserAdjustment(state: State): Promise<NodeResult> {
  const { committed: before, validationErrors: errors, budget } = state;
  const restored = !!before?.isValid;
  const minimum = minimumBudget(state.preferences);
  const impossible = minimum.remaining < 0;
  const { partial, editDays, preferences: p, strategy } = state;
  const overBudget =
    budget!.remaining < 0 || !!strategy?.causes.includes("budget");
  const advice = impossible
    ? [
        `식사와 입장료를 빼고도 최소 ${won(minimum.total)}이 필요합니다. 예산을 그보다 넉넉히 올리거나 인원·기간·이동 수단을 조정해 주세요.`,
      ]
    : partial && overBudget
      ? [
          `예산 ${won(p.budget)}이 부족해 요청을 반영하지 못했습니다.`,
          budget!.remaining < 0
            ? `지금까지 찾은 구성의 비용은 ${won(budget!.total)}입니다.`
            : "",
          editDays.length < days(p)
            ? `이번 요청은 ${editDays.join("·")}일차 안에서만 방법을 찾았고, 다른 날과 숙소는 바꾸지 않았습니다.`
            : "숙소는 바꾸지 않고 방법을 찾았습니다.",
          "예산을 올리거나, 비싼 장소를 빼거나 바꾼 뒤 다시 요청해 주세요.",
          state.locks.length
            ? "고정한 장소를 해제하면 선택지가 늘어납니다."
            : "",
        ].filter(Boolean)
      : [
          budget!.remaining < 0
            ? `지금까지 찾은 구성의 비용은 ${won(budget!.total)}입니다. 예산을 올리거나 인원·기간·이동 수단을 조정해 주세요.`
            : "",
          errors.some((e) => /시간/.test(e))
            ? "하루 종료 시각이나 출발 시각을 늦추거나 방문 수를 줄여 주세요."
            : "",
          errors.some((e) => /^고정/.test(e)) || state.locks.length
            ? "고정한 장소를 해제하면 선택지가 늘어납니다."
            : "",
          errors.some((e) => /부족|조건\(|숙소|방문지 없음/.test(e))
            ? "실내·종류·추가 조건을 완화해 주세요."
            : "",
        ].filter(Boolean);
  const finalResponse = [
    impossible
      ? "고정 비용만으로 예산을 넘어 일정을 계획하지 않았습니다."
      : `${state.retryCount}회 재조정했지만 조건을 모두 만족하지 못했습니다.`,
    ...errors.map((e) => "- " + e),
    ...advice,
    restored ? "이번 변경은 적용하지 않고 이전 일정을 유지했습니다." : "",
    ...state.notices,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    update: {
      finalResponse,
      committed: restored ? before : commit(state),
    },
    output: { finalResponse, restored },
    warning: true,
    message: "사용자의 조건 조정이 필요합니다.",
  };
}
