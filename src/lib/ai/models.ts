import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOpenAI } from "@langchain/openai";
import {
  HumanMessage,
  SystemMessage,
  type AIMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod";
import { config } from "@/lib/config";
import { runTool, type ToolRecord } from "@/lib/tools";

export type Role = "parse" | "planner" | "revision" | "chat";
export type Usage = { input: number; output: number; total: number };
/** 모델과 도구가 실제로 실행될 때마다 호출되는 기록기 */
export type Recorder = {
  usage: (usage: Usage) => void;
  tool: (record: ToolRecord) => void;
};
/** message를 사용자에게 그대로 보여 주는 오류. 키나 내부 정보를 넣지 않는다. */
export class PublicError extends Error {}

/** 역할별 모델(예: ANTHROPIC_PLANNER_MODEL)이 없으면 provider의 기본 모델을 사용한다. */
export function modelName(role: Role) {
  const { provider, model } = config();
  const override = `${provider}_${role}_MODEL`.toUpperCase();
  return (provider !== "mock" && process.env[override]?.trim()) || model;
}
function openaiModel(role: Role) {
  return new ChatOpenAI({
    model: modelName(role),
    timeout: 60000,
    maxRetries: 2,
  });
}
function anthropicModel(role: Role) {
  const model = modelName(role);
  // Claude Opus 5.6은 사고를 끌 수 없고 temperature도 거부한다(400). 사고의 깊이는 effort로만 조절한다.
  const supportsEffort = /^claude-[a-z]+-(5|4-[678])/.test(model);
  return new ChatAnthropic({
    model,
    apiKey: process.env.ANTHROPIC_API_KEY?.trim(),
    // 사고 토큰도 이 한도에 포함되므로 실제 답보다 넉넉하게 잡는다.
    maxTokens: 16000,
    maxRetries: 2,
    clientOptions: { timeout: 180000 },
    ...(supportsEffort && {
      outputConfig: {
        effort: role === "planner" || role === "revision" ? "medium" : "low",
      },
    }),
  });
}
/** 틀린 설정값을 기본값으로 바꿔 실제 호출로 이어지는 일을 막는다. */
export function assertValidSettings() {
  const { invalidSettings } = config();
  if (invalidSettings.length)
    throw new PublicError(
      `환경 변수 설정값이 올바르지 않습니다: ${invalidSettings.join(", ")}`,
    );
}
/** Mock에서 실수로 유료 호출을 하거나, 키가 없는데 조용히 대체되는 일을 막는다. */
function usesClaude() {
  const { provider } = config();
  if (provider === "mock")
    throw new Error("Mock 모드에서는 AI를 호출하지 않습니다.");
  assertValidSettings();
  return provider === "anthropic";
}
/** 토큰을 기록하고, 중간에 끊긴 응답을 성공이나 도구 호출로 처리하지 않게 막는다. */
function accept(message: BaseMessage, recorder: Recorder) {
  const usage = (message as AIMessage).usage_metadata;
  if (usage)
    recorder.usage({
      input: usage.input_tokens,
      output: usage.output_tokens,
      total: usage.total_tokens,
    });
  const { stop_reason, finish_reason } = message.response_metadata as Record<
    string,
    unknown
  >;
  switch (stop_reason ?? finish_reason) {
    case "max_tokens":
    case "length":
    case "model_context_window_exceeded":
      throw new PublicError(
        "AI 응답이 길이 한도에서 잘렸습니다. 여행 기간이나 요청을 줄여 다시 시도하세요.",
      );
    case "refusal":
    case "content_filter":
      throw new PublicError("AI가 이 요청에 대한 답변을 거절했습니다.");
    case "schema_enforcement_failed":
      throw new PublicError(
        "AI 응답 형식이 올바르지 않습니다. 다시 시도하세요.",
      );
  }
}
export function prompt(system: string, data: unknown): BaseMessage[] {
  return [
    new SystemMessage(system),
    new HumanMessage(typeof data === "string" ? data : JSON.stringify(data)),
  ];
}
/** 모든 호출 ID에 응답해야 다음 모델 호출이 유효하다. */
function runCalls(
  role: Role,
  calls: NonNullable<AIMessage["tool_calls"]>,
  tools: StructuredToolInterface[],
  recorder: Recorder,
) {
  return Promise.all(
    calls.map((call) =>
      runTool(tools, call, "llm:" + modelName(role), recorder.tool),
    ),
  );
}

/** Claude의 JSON 출력 형식. zod가 정수에 붙이는 최소·최대 제약은 지원되지 않아 제거한다. */
function jsonFormat(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, {
    override: ({ jsonSchema }) => {
      delete jsonSchema.minimum;
      delete jsonSchema.maximum;
    },
  });
  delete json.$schema;
  return { type: "json_schema" as const, schema: json };
}
/**
 * Claude용: 도구와 출력 형식을 함께 주고, 도구 호출이 끝나면 같은 대화에서 바로 JSON을 받는다.
 * 사고 블록은 도구 목록이 바뀐 대화에서 거부되므로 마지막 호출에도 같은 도구를 보낸다.
 */
async function claudeStructured<T>(
  role: Role,
  schema: z.ZodType<T>,
  messages: BaseMessage[],
  tools: StructuredToolInterface[],
  recorder: Recorder,
  rounds: number,
): Promise<T> {
  const model = anthropicModel(role);
  const outputConfig = { format: jsonFormat(schema) };
  const conversation = [...messages];
  for (let round = 0; ; round++) {
    const answer: AIMessage = await (
      tools.length
        ? model.bindTools(tools, {
            outputConfig,
            // 허용한 횟수를 다 쓰면 도구를 막아 최종 답을 받는다.
            tool_choice: round < rounds ? "auto" : "none",
            cache_control: { type: "ephemeral" },
          })
        : model.withConfig({ outputConfig })
    ).invoke(conversation);
    accept(answer, recorder);
    if (!answer.tool_calls?.length || round >= rounds) {
      const text =
        typeof answer.content === "string"
          ? answer.content
          : answer.content.findLast((block) => block.type === "text")?.text;
      return schema.parse(JSON.parse(String(text)));
    }
    conversation.push(
      answer,
      ...(await runCalls(role, answer.tool_calls, tools, recorder)),
    );
  }
}
/** Zod 스키마로 구조화 응답을 받는다. 형식이 틀리면 성공으로 처리하지 않고 오류를 낸다. */
export async function structured<T extends Record<string, unknown>>(
  role: Role,
  name: string,
  schema: z.ZodType<T>,
  messages: BaseMessage[],
  recorder: Recorder,
): Promise<T> {
  if (usesClaude())
    return claudeStructured(role, schema, messages, [], recorder, 0);
  const { raw, parsed } = await openaiModel(role)
    .withStructuredOutput<T>(schema, { name, includeRaw: true })
    .invoke(messages);
  accept(raw, recorder);
  return schema.parse(parsed);
}
/** 도구를 최대 rounds번까지 쓰게 한 뒤, 그 결과를 본 모델에게 구조화 응답을 받는다. */
export async function structuredWithTools<T extends Record<string, unknown>>(
  role: Role,
  name: string,
  schema: z.ZodType<T>,
  messages: BaseMessage[],
  tools: StructuredToolInterface[],
  recorder: Recorder,
  rounds: number,
): Promise<T> {
  if (usesClaude())
    return claudeStructured(role, schema, messages, tools, recorder, rounds);
  const conversation = await toolLoop(role, messages, tools, recorder, {
    rounds,
  });
  return structured(role, name, schema, conversation, recorder);
}
/**
 * 모델이 요청한 tool_calls를 실행하고 ToolMessage로 돌려주는 과정을 반복한다.
 * 반환된 대화에는 도구 결과가 포함되어 다음 모델 호출이 그대로 활용한다.
 */
export async function toolLoop(
  role: Role,
  messages: BaseMessage[],
  tools: StructuredToolInterface[],
  recorder: Recorder,
  options: { rounds: number; requireFirst?: boolean },
): Promise<BaseMessage[]> {
  const claude = usesClaude();
  const conversation = [...messages];
  for (let round = 0; round < options.rounds; round++) {
    const first = !!options.requireFirst && round === 0;
    const answer: AIMessage = await (
      claude
        ? anthropicModel(role).bindTools(tools, {
            tool_choice: "auto",
            cache_control: { type: "ephemeral" },
          })
        : openaiModel(role).bindTools(
            tools,
            first ? { tool_choice: "required" } : {},
          )
    ).invoke(conversation);
    accept(answer, recorder);
    conversation.push(answer);
    if (answer.tool_calls?.length)
      conversation.push(
        ...(await runCalls(role, answer.tool_calls, tools, recorder)),
      );
    // 최신 Claude는 도구 강제(any/tool)를 400으로 거부하므로, 호출하지 않았으면 한 번 다시 요청한다.
    else if (claude && first)
      conversation.push(
        new HumanMessage(
          "아직 도구를 호출하지 않았습니다. 지금 도구를 호출하세요.",
        ),
      );
    else break;
  }
  return conversation;
}
/** 외부 오류 원문에는 키 일부나 요청 본문이 섞일 수 있어 종류만 알린다. */
export function publicError(error: unknown) {
  if (error instanceof PublicError) return error.message;
  const status = (error as { status?: unknown } | null)?.status;
  const name =
    error instanceof Error ? `${error.name} ${error.constructor.name}` : "";
  if (status === 401 || status === 403)
    return "AI 서비스 인증에 실패했습니다. API 키를 확인하세요.";
  if (status === 404)
    return "AI 모델을 찾지 못했습니다. 모델 설정을 확인하세요.";
  if (status === 429)
    return "AI 서비스 사용 한도를 초과했습니다. 잠시 후 다시 시도하거나 사용량을 확인하세요.";
  if (typeof status === "number") return `AI 서비스 오류(${status})입니다.`;
  if (/timeout|connection/i.test(name))
    return "AI 서비스에 연결하지 못했습니다.";
  if (/zod|parser|parsing|syntax/i.test(name))
    return "AI 응답 형식이 올바르지 않습니다. 다시 시도하세요.";
  return "단계 실행 중 오류가 발생했습니다.";
}
