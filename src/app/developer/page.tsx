import type { Metadata } from "next";
import { DevConsole } from "@/components/dev/dev-console";

export const metadata: Metadata = { title: "개발자 모드, TripMate AI" };

export default function Page() {
  return <DevConsole />;
}
