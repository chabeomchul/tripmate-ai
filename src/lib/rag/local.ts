import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Embeddings } from "@langchain/core/embeddings";

// 서버 PC에서 실행하는 임베딩. 내려받는 것은 모델 파일뿐이며 장소와 질문은 밖으로 보내지 않는다.
export type LocalSpec = {
  id: string;
  /** 고정한 커밋. 저장소가 바뀌어도 같은 가중치를 쓴다. */
  revision: string;
  /** q8: 8비트 양자화 파일(onnx/model_quantized.onnx) */
  dtype: "q8" | "fp16" | "fp32";
  queryPrefix: string;
  documentPrefix: string;
  /** 모델마다 유사도가 퍼지는 폭이 달라, rank의 가산점을 이 배율로 맞춘다. */
  bonusScale: number;
};

const known: Record<string, Omit<LocalSpec, "id" | "dtype">> = {
  // 원본 intfloat/multilingual-e5-small (MIT). e5는 접두사를 붙여 학습됐다.
  "Xenova/multilingual-e5-small": {
    revision: "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
    queryPrefix: "query: ",
    documentPrefix: "passage: ",
    // 상위 1~20위 유사도 폭: Mock 약 0.36, 이 모델 약 0.06 (원래 평가 질문 20개 기준)
    bonusScale: 0.17,
  },
  // 원본 sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0)
  "Xenova/paraphrase-multilingual-MiniLM-L12-v2": {
    revision: "2c4055b12046f11709e9df2c122e59ffbdc2f900",
    queryPrefix: "",
    documentPrefix: "",
    bonusScale: 0.5, // 상위 1~20위 폭 약 0.17
  },
};

export function localSpec(id: string): LocalSpec {
  const spec = known[id] ?? {
    revision: "main",
    queryPrefix: "",
    documentPrefix: "",
    bonusScale: 1,
  };
  return { id, dtype: "q8", ...spec };
}

/** 벡터 값에 영향을 주는 설정을 모두 담는다. 하나라도 바뀌면 캐시를 새로 만든다. */
export const localCacheKey = (s: LocalSpec) =>
  JSON.stringify([
    "local",
    s.id,
    s.revision,
    s.dtype,
    "mean-normalize",
    s.queryPrefix,
    s.documentPrefix,
  ]);

const modelFiles = {
  q8: "model_quantized.onnx",
  fp16: "model_fp16.onnx",
  fp32: "model.onnx",
};

/**
 * 모델을 읽고 받는 폴더. 이미 받은 모델은 앱 폴더에서 읽고, 없는데 앱 폴더에
 * 쓸 수 없으면(Vercel 함수는 읽기 전용) 임시 폴더에 받는다.
 */
export function modelDir(
  spec: LocalSpec,
  root = process.cwd(),
  temp = tmpdir(),
) {
  const own = path.join(root, ".cache", "models", spec.revision);
  if (existsSync(path.join(own, spec.id, "onnx", modelFiles[spec.dtype])))
    return own;
  try {
    mkdirSync(own, { recursive: true });
    accessSync(own, constants.W_OK);
    return own;
  } catch {
    return path.join(temp, "tripmate", "models", spec.revision);
  }
}

export type Extract = (texts: string[]) => Promise<number[][]>;
export type Loader = (spec: LocalSpec) => Promise<Extract>;
type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** 공식 저장소 밖의 주소는 거절하고, 환경의 HF 토큰이 요청에 실리지 않게 지운다. */
export function onlyHuggingFace(base: Fetch): Fetch {
  return async (input, init) => {
    if (new URL(input).origin !== "https://huggingface.co")
      throw new Error("모델은 huggingface.co에서만 내려받습니다.");
    const headers = new Headers(init?.headers);
    headers.delete("authorization");
    return base(input, { ...init, headers });
  };
}

// 라이브러리는 캐시가 있어도 파일 정보를 조회하므로, 먼저 내려받은 파일만으로 불러온다.
export async function cachedFirst<T>(load: (localOnly: boolean) => Promise<T>) {
  try {
    return await load(true);
  } catch {
    return load(false);
  }
}

const loadTransformers: Loader = async (spec) => {
  // Mock과 OpenAI 모드에서는 네이티브 실행 파일을 불러오지 않는다.
  const { env, pipeline } = await import("@huggingface/transformers");
  // 라이브러리 내부의 파일 확인은 revision 옵션을 넘겨받지 못해 main을 조회한다.
  // 그래서 주소 틀에 커밋을 고정하고, 캐시 폴더를 커밋별로 나눈다.
  env.cacheDir = modelDir(spec);
  // "내려받은 파일만" 옵션은 로컬 모델이 꺼져 있으면 설정 오류를 낸다.
  // 캐시 폴더의 배치(<id>/onnx/...)가 로컬 모델 폴더와 같으므로 그대로 가리킨다.
  env.localModelPath = env.cacheDir;
  env.remotePathTemplate = `{model}/resolve/${encodeURIComponent(spec.revision)}/`;
  env.allowLocalModels = true;
  env.remoteHost = "https://huggingface.co/";
  env.fetch = onlyHuggingFace(fetch);
  const extractor = await cachedFirst((localOnly) =>
    pipeline("feature-extraction", spec.id, {
      dtype: spec.dtype,
      local_files_only: localOnly,
    }),
  );
  return async (texts) =>
    (
      await extractor(texts, { pooling: "mean", normalize: true })
    ).tolist() as number[][];
};

function reason(error: unknown) {
  const text = `${error instanceof Error ? error.message : error} ${(error as { cause?: { code?: string } })?.cause?.code ?? ""}`;
  if (
    /fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|timeout|network/i.test(
      text,
    )
  )
    return "huggingface.co에서 모델을 내려받지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.";
  if (/ENOSPC/i.test(text)) return "디스크 공간이 부족합니다.";
  if (/alloc|out of memory|ENOMEM/i.test(text))
    return "메모리가 부족합니다. 다른 프로그램을 닫고 다시 시도하세요.";
  if (/could not locate|unauthorized|not found|40[134]/i.test(text))
    return "모델 파일을 찾지 못했습니다. LOCAL_EMBEDDING_MODEL 값을 확인하세요.";
  return ".cache/models의 해당 모델 폴더를 지우고 다시 시도하세요.";
}

export class LocalEmbeddings extends Embeddings {
  private model?: Promise<Extract>;
  constructor(
    private spec: LocalSpec,
    private loader: Loader = loadTransformers,
  ) {
    super({});
  }

  // 동시 요청은 같은 Promise를 기다려 모델을 한 번만 불러온다. 실패하면 비워 두어 재시도한다.
  private load() {
    this.model ??= this.loader(this.spec).catch(async (error) => {
      this.model = undefined;
      // ai/models가 검색 모듈을 거꾸로 불러오므로 순환 참조를 피해 필요할 때 가져온다.
      const { PublicError } = await import("@/lib/ai/models");
      throw new PublicError(
        `로컬 임베딩 모델(${this.spec.id})을 준비하지 못했습니다. ${reason(error)}`,
        { cause: error },
      );
    });
    return this.model;
  }

  /** 모델을 미리 불러온다(없으면 내려받는다). 인덱싱 단계에서 호출한다. */
  async ready() {
    await this.load();
  }

  private async embed(texts: string[], prefix: string) {
    const extract = await this.load();
    const vectors: number[][] = [];
    // 메모리 사용을 제한하려고 작은 묶음으로 나눠 계산한다.
    for (let i = 0; i < texts.length; i += 16)
      vectors.push(
        ...(await extract(texts.slice(i, i + 16).map((t) => prefix + t))),
      );
    return vectors;
  }

  embedDocuments(texts: string[]) {
    return this.embed(texts, this.spec.documentPrefix);
  }
  embedQueries(texts: string[]) {
    return this.embed(texts, this.spec.queryPrefix);
  }
  async embedQuery(text: string) {
    return (await this.embedQueries([text]))[0];
  }
}
