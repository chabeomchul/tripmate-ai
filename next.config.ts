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
  // Vercel 함수는 압축 전 250MB까지다. 빌드 때 받은 모델과 색인은 싣고, 다른 운영체제용
  // 실행 파일과 개인 기록·비밀 파일은 뺀다. libonnxruntime은 추적에 잡히지 않아 직접 넣는다.
  outputFileTracingIncludes: {
    "/api/*": [
      "./.cache/models/**/*",
      "./.cache/embeddings/**/*.json",
      "./node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v*/linux/x64/*",
    ],
  },
  outputFileTracingExcludes: {
    "/*": [
      "./node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v*/{darwin,win32}/**/*",
      "./node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v*/linux/arm64/**/*",
      "./.data/**/*",
      "./.work/**/*",
      "./.env*",
    ],
  },
};
export default nextConfig;
