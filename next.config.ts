import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  serverExternalPackages: [
    "@langchain/langgraph",
    "@langchain/openai",
    "@langchain/anthropic",
    "@langchain/core",
    "langchain",
    // 로컬 임베딩: 네이티브 실행 파일은 번들에 넣지 않고 node_modules에서 불러온다.
    "@huggingface/transformers",
    "onnxruntime-node",
  ],
};
export default nextConfig;
