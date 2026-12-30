"use client";
import { useEffect, useRef, type FormEvent } from "react";
import { LoaderCircle, Send } from "lucide-react";
import { cn } from "@/components/lib/cn";
import { nodeInfo } from "@/components/lib/workflow";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/field";
import { EditRecovery, StopWaiting } from "./run-recovery";
import { RunTimer } from "./run-timer";
import { useTripStore } from "@/stores/trip-store";

const suggestions = [
  "비용을 더 줄여 주세요",
  "비가 와도 갈 수 있는 곳으로 바꿔 주세요",
  "일정을 조금 더 여유롭게 해 주세요",
];

export function ChatPanel({ onCompare }: { onCompare: () => void }) {
  const messages = useTripStore((s) => s.messages);
  const run = useTripStore((s) => s.run);
  const revise = useTripStore((s) => s.revise);
  const changed = useTripStore(
    (s) => !!s.trip?.previousItinerary.length && !s.trip.restored,
  );
  // 다시 로그인하고 돌아와도 쓰던 글이 남도록 화면이 아닌 저장소에 둔다.
  const text = useTripStore((s) => s.chatText);
  const setText = useTripStore((s) => s.setChatText);
  const list = useRef<HTMLDivElement>(null);
  const busy = run.status === "streaming";
  // 새 일정 만들기의 진행과 오류는 진행 영역에만 보여 준다.
  const editing = !!run.request && run.request.path !== "travel/generate";
  const latest = run.logs.at(-1)?.nodeName;

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages, busy]);

  function send(message: string) {
    if (!message.trim() || busy) return;
    void revise("chat", { message: message.trim() });
    setText("");
  }
  return (
    <section
      aria-label="채팅으로 일정 바꾸기"
      className="flex flex-col rounded-2xl border bg-white lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)]"
    >
      <h3 className="px-5 pt-5 text-lg font-bold">채팅으로 바꾸기</h3>
      <div
        ref={list}
        role="log"
        tabIndex={0}
        aria-label="대화 내용"
        className="max-h-96 min-h-32 flex-1 space-y-3 overflow-y-auto px-5 py-4"
      >
        {messages.map((m, i) => (
          <p
            key={i}
            className={cn(
              "w-fit max-w-[92%] rounded-xl px-3.5 py-2.5 text-[15px] whitespace-pre-line",
              m.role === "user"
                ? "ml-auto rounded-br-sm bg-sea text-white"
                : "rounded-bl-sm bg-foam",
            )}
          >
            {m.text}
          </p>
        ))}
        {editing && busy && (
          <div className="space-y-2 text-sm text-basalt">
            <p className="flex items-center gap-2">
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
              {run.recovering
                ? "연결이 끊겨 서버에서 결과를 확인하고 있어요"
                : (latest && nodeInfo[latest]?.friendly) ||
                  "서버에 요청을 보냈어요"}
              <RunTimer />
            </p>
            {run.recovering && <StopWaiting />}
          </div>
        )}
        {/* 좁은 화면에서는 하단 막대가 같은 오류를 보여 준다. */}
        {editing && run.status === "error" && (
          <div
            role="alert"
            className="space-y-2 rounded-xl bg-danger-soft p-3.5 text-sm max-lg:hidden"
          >
            <p>{run.error}</p>
            <EditRecovery />
          </div>
        )}
      </div>
      {changed && !busy && (
        <Button
          variant="ghost"
          size="sm"
          className="mx-5 mb-2 self-start"
          onClick={onCompare}
        >
          수정 전후 비교하기
        </Button>
      )}
      <div className="border-t p-4">
        <div className="mb-3 flex flex-wrap gap-1.5">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              disabled={busy}
              onClick={() => send(s)}
              className="min-h-9 rounded-lg bg-foam px-3 py-1.5 text-left text-sm text-basalt hover:bg-shallow hover:text-ink disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>
        <form
          className="flex items-end gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            send(text);
          }}
        >
          <label htmlFor="chat-message" className="sr-only">
            바꾸고 싶은 점
          </label>
          <textarea
            id="chat-message"
            rows={1}
            maxLength={1000}
            value={text}
            placeholder="바꾸고 싶은 점을 적어 주세요"
            className={cn(controlClass, "h-auto min-h-11 resize-none py-2.5")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // 한글 조합 중의 Enter는 글자 확정이므로 전송하지 않는다.
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                send(text);
              }
            }}
          />
          <Button
            type="submit"
            size="icon"
            aria-label="보내기"
            disabled={busy || !text.trim()}
          >
            <Send />
          </Button>
        </form>
      </div>
    </section>
  );
}
