import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // `next dev`가 AGENTS.md를 만들지 않게 한다. 두 기능이 각각 파일을 쓰므로 모두 끈다.
  agentRules: false,
  experimental: { agentUpgrade: false },
  serverExternalPackages: [
    "@langchain/langgraph",
    "@langchain/openai",
    "@langchain/anthropic",
    "@langchain/core",
    "langchain",
  ],
};
export default nextConfig;
