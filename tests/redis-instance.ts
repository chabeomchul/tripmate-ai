// Vercel의 함수 인스턴스 하나를 흉내 내는 프로세스. 메모리를 공유하지 않고 IPC로 route를 호출한다.
import { get, post, remove } from "./api";

export type Call = {
  id: number;
  method: "GET" | "POST" | "DELETE";
  path: string;
  cookie: string;
  body?: unknown;
};

process.on("message", async (call: Call) => {
  const reply = (part: object) => process.send!({ id: call.id, ...part });
  try {
    const res =
      call.method === "GET"
        ? await get(call.path, call.cookie)
        : call.method === "DELETE"
          ? await remove(call.path, call.cookie)
          : await post(call.path, call.body, call.cookie);
    // 상태는 먼저 알려야 실행 중인 스트림을 기다리지 않고 동시 요청을 시험할 수 있다.
    reply({
      status: res.status,
      setCookie: res.headers.get("set-cookie"),
    });
    reply({ text: await res.text() });
  } catch (e) {
    reply({ failed: String((e as Error).stack ?? e) });
  }
});
process.send!({ ready: true });
