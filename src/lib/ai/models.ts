import { ChatOpenAI } from "@langchain/openai";
import {
  HumanMessage,
  SystemMessage,
  type AIMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { StructuredToolInterface } from "@langchain/core/tools";
import type { z } from "zod";
import { config } from "@/lib/config";
import { runTool, type ToolRecord } from "@/lib/tools";

export type Role = "parse" | "planner" | "revision" | "chat";
export type Usage = { input: number; output: number; total: number };
/** 모델과 도구가 실제로 실행될 때마다 호출되는 기록기 */
export type Recorder = {
  usage: (usage: Usage) => void;
  tool: (record: ToolRecord) => void;
};
const overrides: Record<Role, string> = {
  parse: "OPENAI_PARSE_MODEL",
  planner: "OPENAI_PLANNER_MODEL",
  revision: "OPENAI_REVISION_MODEL",
  chat: "OPENAI_CHAT_MODEL",
};
/** 역할별 모델이 없으면 OPENAI_MODEL(기본값은 config)을 사용한다. */
export function modelName(role: Role) {
  return process.env[overrides[role]]?.trim() || config().model;
}
function chatModel(role: Role) {
  // Mock에서 실수로 유료 호출을 하거나, 키가 없는데 조용히 대체되는 일을 막는다.
  if (config().mock) throw new Error("Mock 모드에서는 AI를 호출하지 않습니다.");
  return new ChatOpenAI({
    model: modelName(role),
    timeout: 60000,
    maxRetries: 2,
  });
}
function recordUsage(message: BaseMessage, recorder: Recorder) {
  const usage = (message as AIMessage).usage_metadata;
  if (usage)
    recorder.usage({
      input: usage.input_tokens,
      output: usage.output_tokens,
      total: usage.total_tokens,
    });
}
export function prompt(system: string, data: unknown): BaseMessage[] {
  return [
    new SystemMessage(system),
    new HumanMessage(typeof data === "string" ? data : JSON.stringify(data)),
  ];
}
/** Zod 스키마로 구조화 응답을 받는다. 형식이 틀리면 성공으로 처리하지 않고 오류를 낸다. */
export async function structured<T extends Record<string, unknown>>(
  role: Role,
  name: string,
  schema: z.ZodType<T>,
  messages: BaseMessage[],
  recorder: Recorder,
): Promise<T> {
  const { raw, parsed } = await chatModel(role)
    .withStructuredOutput<T>(schema, { name, includeRaw: true })
    .invoke(messages);
  recordUsage(raw, recorder);
  return schema.parse(parsed);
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
  const model = chatModel(role);
  const conversation = [...messages];
  for (let round = 0; round < options.rounds; round++) {
    const answer = await model
      .bindTools(
        tools,
        options.requireFirst && round === 0 ? { tool_choice: "required" } : {},
      )
      .invoke(conversation);
    recordUsage(answer, recorder);
    conversation.push(answer);
    if (!answer.tool_calls?.length) break;
    // 모든 호출 ID에 응답해야 다음 모델 호출이 유효하다.
    conversation.push(
      ...(await Promise.all(
        answer.tool_calls.map((call) =>
          runTool(tools, call, "llm:" + modelName(role), recorder.tool),
        ),
      )),
    );
  }
  return conversation;
}
/** 외부 오류 원문에는 키 일부나 요청 본문이 섞일 수 있어 종류만 알린다. */
export function publicError(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  const name = error instanceof Error ? error.name : "";
  if (status === 401 || status === 403) return "AI 서비스 인증에 실패했습니다.";
  if (status === 429) return "AI 서비스 사용 한도를 초과했습니다.";
  if (typeof status === "number") return `AI 서비스 오류(${status})입니다.`;
  if (/timeout|connection/i.test(name))
    return "AI 서비스에 연결하지 못했습니다.";
  if (/zod|parser|parsing/i.test(name))
    return "AI 응답 형식이 올바르지 않습니다.";
  return "단계 실행 중 오류가 발생했습니다.";
}
