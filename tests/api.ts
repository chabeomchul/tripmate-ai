// Route Handler를 서버 없이 직접 호출하는 교육용 도우미.
// graph/rag 모듈이 병합되어야 route를 불러올 수 있으므로 지연 import 한다.
import "./temp-data";
import { existsSync } from "node:fs";
import { NextRequest } from "next/server";
import assert from "node:assert/strict";
import type { Log, Preferences, Trip } from "../src/types";

export const merged = ["graph", "rag"].every((m) =>
  existsSync(new URL(`../src/lib/${m}/index.ts`, import.meta.url)),
);
export const pending = merged
  ? false
  : "src/lib/graph · src/lib/rag 미병합 (통합 후 실행 필요)";

const load = () => import("../src/app/api/[...path]/route");
const url = (path: string) => "http://localhost/api/" + path;

export async function session() {
  const { GET } = await load();
  const res = await GET(new NextRequest(url("config")));
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie")!.split(";")[0];
}

export async function get(path: string, cookie: string) {
  const { GET } = await load();
  return GET(new NextRequest(url(path), { headers: { cookie } }));
}

export async function post(
  path: string,
  body: unknown,
  cookie = "",
  headers: Record<string, string> = {},
) {
  const { POST } = await load();
  return POST(
    new NextRequest(url(path), {
      method: "POST",
      headers: { cookie, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

export async function remove(
  path: string,
  cookie = "",
  headers: Record<string, string> = {},
) {
  const { DELETE } = await load();
  return DELETE(
    new NextRequest(url(path), {
      method: "DELETE",
      headers: { cookie, ...headers },
    }),
  );
}

type Line =
  | { type: "log"; log: Log }
  | { type: "result"; trip: Trip }
  | { type: "error"; error: string };

export async function ndjson(res: Response): Promise<Line[]> {
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /ndjson/);
  const text = await res.text();
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Line);
}

/** 스트림을 끝까지 읽고 결과 Trip과 노드 로그를 돌려준다. */
export async function trip(path: string, body: unknown, cookie: string) {
  const lines = await ndjson(await post(path, body, cookie));
  const last = lines.at(-1)!;
  assert.equal(last.type, "result", JSON.stringify(last));
  return {
    trip: (last as Extract<Line, { type: "result" }>).trip,
    logs: lines.flatMap((l) => (l.type === "log" ? [l.log] : [])),
  };
}

export const generate = (cookie: string, p: Preferences) =>
  trip("travel/generate", p, cookie);
