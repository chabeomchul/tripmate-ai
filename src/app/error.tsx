"use client";
import { Button } from "@/components/ui/button";

export default function ErrorPage({
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl px-4 py-24">
      <h1 className="text-2xl font-bold">화면을 표시하지 못했습니다</h1>
      <p className="mt-2 text-basalt">
        다시 불러와도 같은 문제가 생기면 페이지를 새로고침하세요.
      </p>
      <Button className="mt-6" onClick={reset}>
        다시 불러오기
      </Button>
    </div>
  );
}
