import {
  tool,
  ToolInputParsingException,
  type StructuredToolInterface,
} from "@langchain/core/tools";
import { ToolMessage } from "@langchain/core/messages";
import type { ToolCall } from "@langchain/core/messages/tool";
import { z } from "zod";
import {
  categories,
  type Place,
  type Preferences,
  type SearchOptions,
  type SearchResult,
} from "@/types";
import { budget, distance, open, price, schedule, travel } from "@/lib/engine";
import { places, search } from "@/lib/rag";

/** 도구가 공유하는 실행 환경. known에 있는(=검색된) 장소 ID만 계산에 쓸 수 있다. */
export type ToolEnv = {
  preferences: Preferences;
  exclude: string[];
  known: Map<string, Place>;
  results: SearchResult[];
};
export type ToolRecord = {
  callId: string;
  name: string;
  actor: string;
  status: "success" | "error";
  input: unknown;
  output: unknown;
  startedAt: string;
  durationMs: number;
};
/** 모델이 인자를 고쳐 다시 호출할 수 있는 오류 */
class ToolUsageError extends Error {}

const airport = { latitude: 33.5113, longitude: 126.493 };
const id = z.string().describe('검색 결과의 장소 ID. 제주공항은 "airport"');
const searchFields = {
  query: z.string().min(1).describe("한국어 검색어"),
  indoorOnly: z.boolean().nullish(),
  rainOnly: z.boolean().nullish(),
  preferFree: z.boolean().nullish().describe("무료·저비용 우선"),
  topK: z.number().int().min(1).max(50).nullish(),
  threshold: z.number().min(0).max(1).nullish(),
};
export type TravelBudgetInput = {
  hotelId: string | null;
  days: { day: number; placeIds: string[] }[];
};

export function createTools(env: ToolEnv) {
  function find(placeId: string) {
    const place = env.known.get(placeId);
    if (!place)
      throw new ToolUsageError("검색 결과에 없는 장소 ID: " + placeId);
    return place;
  }
  const point = (placeId: string) =>
    placeId === "airport" ? airport : find(placeId);
  async function runSearch(
    input: z.infer<z.ZodObject<typeof searchFields>>,
    category?: SearchOptions["category"],
  ) {
    const result = await search({
      query: input.query,
      category,
      indoorOnly: input.indoorOnly ?? undefined,
      rainOnly: input.rainOnly ?? undefined,
      preferFree: input.preferFree ?? undefined,
      topK: input.topK ?? undefined,
      threshold: input.threshold ?? undefined,
      exclude: env.exclude,
      preferences: env.preferences,
    });
    env.results.push(result);
    for (const { place } of result.hits) env.known.set(place.id, place);
    return JSON.stringify({
      count: result.hits.length,
      places: result.hits.map(({ place, score }) => ({
        ...describe(place, env.preferences),
        score: Number(score.toFixed(3)),
      })),
    });
  }
  return [
    tool((input) => runSearch(input, input.category ?? undefined), {
      name: "searchPlaces",
      description:
        "제주 관광지, 실내 명소, 체험, 카페, 숙소를 지식 베이스에서 검색한다.",
      schema: z.object({
        ...searchFields,
        category: z.enum(categories).nullish(),
      }),
    }),
    tool((input) => runSearch(input, "restaurant"), {
      name: "searchRestaurants",
      description: "제주 음식점을 지식 베이스에서 검색한다.",
      schema: z.object(searchFields),
    }),
    tool(
      ({ fromId, toId }) =>
        JSON.stringify({
          kilometers: Number(distance(point(fromId), point(toId)).toFixed(2)),
          basis: "직선거리",
        }),
      {
        name: "calculateDistance",
        description: "두 장소 사이의 직선거리(km)를 계산한다.",
        schema: z.object({ fromId: id, toId: id }),
      },
    ),
    tool(
      ({ fromId, toId }) =>
        JSON.stringify({
          minutes: travel(
            point(fromId),
            point(toId),
            env.preferences.transportation,
          ),
          transportation: env.preferences.transportation,
        }),
      {
        name: "calculateTravelTime",
        description:
          "선택한 이동 수단으로 두 장소 사이의 예상 이동 시간(분)을 구한다.",
        schema: z.object({ fromId: id, toId: id }),
      },
    ),
    tool(
      ({ hotelId, days }) => {
        const hotel = hotelId ? find(hotelId) : undefined;
        if (hotel && hotel.category !== "hotel")
          throw new ToolUsageError("숙소가 아닌 장소 ID: " + hotelId);
        const context = days.flatMap((d) => d.placeIds.map(find));
        const { itinerary } = schedule(
          env.preferences,
          days.map(({ day, placeIds }) => ({
            day,
            visits: placeIds.map((placeId) => ({ placeId, reason: "" })),
          })),
          context,
          hotel,
          places,
        );
        return JSON.stringify(budget(env.preferences, itinerary, hotel));
      },
      {
        name: "calculateTravelBudget",
        description:
          "일차별 장소와 숙소로 전체 여행 비용과 남는 예산을 계산한다.",
        schema: z.object({
          hotelId: z.string().nullable(),
          days: z.array(
            z.object({ day: z.number().int(), placeIds: z.array(z.string()) }),
          ),
        }),
      },
    ),
    tool(
      ({ placeId, arrival, departure }) => {
        const place = find(placeId);
        return JSON.stringify({
          open: open(place, arrival, departure),
          openTime: place.openTime,
          closeTime: place.closeTime,
          durationMinutes: place.durationMinutes,
        });
      },
      {
        name: "checkOpeningHours",
        description:
          "도착·출발 시각이 영업시간과 권장 체류 시간을 만족하는지 확인한다.",
        schema: z.object({
          placeId: z.string(),
          arrival: z.string().regex(/^\d{2}:\d{2}$/),
          departure: z.string().regex(/^\d{2}:\d{2}$/),
        }),
      },
    ),
  ] as unknown as StructuredToolInterface[];
}
/** 모델에 넘기는 장소 요약. 가격은 현재 인원 기준으로 미리 계산한다. */
export function describe(place: Place, p: Preferences) {
  return {
    id: place.id,
    name: place.name,
    category: place.category,
    region: place.region,
    tags: place.tags,
    cost: price(place, p),
    hours: place.openTime + "~" + place.closeTime,
    durationMinutes: place.durationMinutes,
    indoor: place.indoor,
    rainAvailable: place.rainAvailable,
  };
}
/** 도구 한 번을 실행하고 호출 ID, 입력, 출력, 시간, 호출 주체를 기록한다. */
export async function runTool(
  tools: StructuredToolInterface[],
  call: ToolCall,
  actor: string,
  record: (entry: ToolRecord) => void,
): Promise<ToolMessage> {
  const callId = call.id || crypto.randomUUID();
  const startedAt = new Date();
  const start = performance.now();
  function finish(status: ToolRecord["status"], output: unknown) {
    record({
      callId,
      name: call.name,
      actor,
      status,
      input: call.args,
      output,
      startedAt: startedAt.toISOString(),
      durationMs: Math.round(performance.now() - start),
    });
  }
  try {
    const target = tools.find((t) => t.name === call.name);
    if (!target) throw new ToolUsageError("없는 도구: " + call.name);
    const message: ToolMessage = await target.invoke({
      ...call,
      id: callId,
      type: "tool_call",
    });
    finish("success", JSON.parse(String(message.content)));
    return message;
  } catch (error) {
    const usage =
      error instanceof ToolUsageError ||
      error instanceof ToolInputParsingException;
    const text =
      error instanceof ToolUsageError
        ? error.message
        : usage
          ? "도구 인자 형식이 올바르지 않습니다."
          : "도구 실행에 실패했습니다.";
    finish("error", { error: text });
    // 인자 실수는 모델에게 알려 고치게 하고, 검색 장애 같은 실제 실패는 숨기지 않고 전파한다.
    if (!usage) throw error;
    return new ToolMessage({
      content: JSON.stringify({ error: text }),
      tool_call_id: callId,
      name: call.name,
      status: "error",
    });
  }
}
/** 모델이 아닌 그래프 노드가 같은 도구를 직접 사용할 때의 진입점 */
export async function callTool<T>(
  tools: StructuredToolInterface[],
  name: string,
  args: Record<string, unknown>,
  actor: string,
  record: (entry: ToolRecord) => void,
): Promise<T> {
  const message = await runTool(
    tools,
    { id: "graph_" + crypto.randomUUID(), name, args },
    actor,
    record,
  );
  const output = JSON.parse(String(message.content));
  if (message.status === "error") throw new Error(output.error);
  return output as T;
}
