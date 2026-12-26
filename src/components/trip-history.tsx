"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, History, LoaderCircle, Trash2 } from "lucide-react";
import {
  groupHistory,
  savedLabel,
  type SavedTrip,
} from "@/components/lib/history";
import { Button } from "@/components/ui/button";
import { useTripStore } from "@/stores/trip-store";

const nameOf = (trip: SavedTrip) => trip.title || "제목 없는 일정";
const detailOf = (trip: SavedTrip) =>
  [savedLabel(trip.savedAt), trip.edits && `수정 ${trip.edits}회`]
    .filter(Boolean)
    .join(", ");

export function TripHistory() {
  const history = useTripStore((s) => s.config?.history);
  const openThread = useTripStore((s) => s.openThread);
  const busy = useTripStore((s) => s.run.status === "streaming");
  const [target, setTarget] = useState<SavedTrip | null>(null);
  const [status, setStatus] = useState("");
  const menu = useRef<HTMLDetailsElement>(null);
  const router = useRouter();
  const trips = groupHistory(history ?? []);

  // 확인 창이 닫히면 목록을 다시 열어, 남은 일정을 보고 이어서 고를 수 있게 한다.
  function closeDialog() {
    setTarget(null);
    if (!menu.current) return;
    menu.current.open = true;
    menu.current.querySelector("summary")?.focus();
  }
  return (
    <>
      <span role="status" className="sr-only">
        {status}
      </span>
      {trips.length > 0 && (
        <details
          ref={menu}
          className="relative"
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !menu.current?.open) return;
            menu.current.open = false;
            menu.current.querySelector("summary")?.focus();
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget))
              e.currentTarget.open = false;
          }}
        >
          <summary className="flex min-h-11 list-none items-center gap-1.5 rounded-lg px-2.5 text-[15px] font-semibold text-basalt hover:bg-foam hover:text-ink sm:px-3 [&::-webkit-details-marker]:hidden">
            <History className="size-4" aria-hidden />
            <span className="max-sm:sr-only">지난 일정</span>
            <ChevronDown className="size-4 max-sm:hidden" aria-hidden />
          </summary>
          {/* 버튼 사이의 빈 곳을 눌러도 초점이 목록 안에 남도록 tabIndex를 둔다. */}
          <ul
            tabIndex={-1}
            className="absolute right-0 mt-1 max-h-80 w-80 overflow-y-auto rounded-xl border bg-white p-1.5 shadow-panel max-sm:fixed max-sm:inset-x-4 max-sm:top-17 max-sm:w-auto"
          >
            {trips.map((trip) => (
              <li key={trip.threadId} className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={busy}
                  className="min-h-11 min-w-0 flex-1 rounded-lg px-3 py-2 text-left hover:bg-foam disabled:opacity-50"
                  onClick={() => {
                    if (menu.current) menu.current.open = false;
                    router.push("/");
                    void openThread(trip.threadId);
                  }}
                >
                  <span className="block truncate text-[15px]">
                    {nameOf(trip)}
                  </span>
                  {detailOf(trip) && (
                    <span className="block text-sm text-basalt">
                      {detailOf(trip)}
                    </span>
                  )}
                </button>
                <Button
                  variant="danger"
                  size="icon"
                  disabled={busy}
                  title={
                    busy ? "실행이 끝난 뒤 삭제할 수 있습니다" : "일정 삭제"
                  }
                  aria-label={`일정 삭제: ${nameOf(trip)}`}
                  onClick={() => {
                    setStatus("");
                    setTarget(trip);
                  }}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {target && (
        <DeleteDialog
          trip={target}
          onClose={closeDialog}
          onDeleted={() => setStatus("일정을 삭제했습니다.")}
        />
      )}
    </>
  );
}

type DialogProps = {
  trip: SavedTrip;
  onClose: () => void;
  onDeleted: () => void;
};
function DeleteDialog({ trip, onClose, onDeleted }: DialogProps) {
  const deleteThread = useTripStore((s) => s.deleteThread);
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // showModal은 초점을 창 안에 가두고 Esc로 닫게 해 준다.
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  async function remove() {
    setPending(true);
    setError(null);
    const failure = await deleteThread(trip.threadId);
    setPending(false);
    if (failure) return setError(failure);
    onDeleted();
    dialog.current?.close();
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="delete-title"
      aria-describedby="delete-detail"
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border bg-white p-5 text-ink shadow-panel backdrop:bg-ink/40"
      onClose={onClose}
      onCancel={(e) => {
        if (pending) e.preventDefault();
      }}
    >
      <h2 id="delete-title" className="text-lg font-bold">
        이 일정을 삭제할까요?
      </h2>
      <div id="delete-detail" className="mt-2 text-[15px]">
        <p className="line-clamp-3 font-semibold wrap-anywhere">
          {nameOf(trip)}
        </p>
        <p className="text-sm text-basalt">{detailOf(trip)}</p>
        <p className="mt-2">
          {trip.edits > 0 && "수정한 기록도 모두 지워집니다. "}삭제하면 되돌릴
          수 없습니다.
        </p>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button
          variant="outline"
          disabled={pending}
          onClick={() => dialog.current?.close()}
        >
          취소
        </Button>
        <Button
          variant="danger"
          className="border border-danger"
          disabled={pending}
          onClick={() => void remove()}
        >
          {pending && <LoaderCircle className="animate-spin" />}
          {pending ? "삭제하는 중" : "삭제"}
        </Button>
      </div>
    </dialog>
  );
}
