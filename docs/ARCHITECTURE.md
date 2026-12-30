# 아키텍처

> 그래프 연결선은 `src/lib/graph/index.ts`의 실제 구현과 대조했습니다. 노드 이름은 `src/types.ts`의 `nodes`가 기준입니다.

## 전체 구조

```mermaid
flowchart LR
  UI[브라우저 UI<br/>일정 · 검색 실험실 · 그래프 시각화]
  P[proxy.ts<br/>로그인 확인]
  API[Route Handler<br/>로그인 재확인 · 세션 · Zod · NDJSON]
  G[LangGraph<br/>runTrip]
  R[RAG<br/>search · ensureIndex]
  E[engine<br/>일정 · 예산 · 검증]
  L[(LLM<br/>Claude 또는 OpenAI)]
  M[(OpenAI 임베딩)]
  LM[(로컬 임베딩 모델<br/>.cache/models)]
  D[(장소 데이터<br/>임베딩 캐시)]
  S[(일정 저장소<br/>파일 또는 Redis)]

  UI -->|모든 요청| P
  P -->|통과| API
  API -->|NDJSON log / result| UI
  API --> G
  API <-->|storage| S
  API -->|debug| R
  G --> R
  G --> E
  G -->|전체 Mock이 아니면| L
  R -->|EMBEDDING_PROVIDER=openai| M
  R -->|EMBEDDING_PROVIDER=local| LM
  R --> D
```

LLM과 검색 임베딩은 따로 고릅니다. LLM은 `LLM_PROVIDER`, 임베딩은 `EMBEDDING_PROVIDER`로 정합니다. `local`은 서버 PC에서 모델을 실행하므로 키와 비용이 없고, `openai`는 `OPENAI_API_KEY`가 필요합니다(Anthropic은 임베딩 API가 없습니다).

| 모드                     | 설정                        | LLM              | 임베딩           |
| ------------------------ | --------------------------- | ---------------- | ---------------- |
| 전체 Mock                | `ENABLE_MOCK_MODE=true`     | 호출 안 함(규칙) | 호출 안 함(Mock) |
| 실제 LLM + Mock 검색     | `ENABLE_MOCK_SEARCH=true`   | 호출             | 호출 안 함(Mock) |
| 실제 LLM + 로컬 임베딩   | `EMBEDDING_PROVIDER=local`  | 호출             | 서버 PC에서 실행 |
| 실제 LLM + OpenAI 임베딩 | `EMBEDDING_PROVIDER=openai` | 호출             | 호출             |

LLM과 OpenAI 임베딩 호출에는 비용이 듭니다. 장소 벡터는 `.cache/embeddings` 아래 설정별 폴더에 저장해 재사용하고 바뀐 장소만 다시 임베딩합니다. 모델, revision, 양자화, 접두사 중 하나라도 바뀌면 다른 폴더를 쓰며, 한 설정의 정리가 다른 설정의 캐시를 지우지 않습니다.

## 그래프 분기

```mermaid
flowchart TD
  S([시작]) --> P{parseRequest}
  P -->|계획 가능| RT[retrievePlaces]
  P -->|최소 비용이 예산 초과| U[requestUserAdjustment]
  RT --> RK[rankPlaces]
  RK --> GI[generateItinerary]
  GI --> BS[buildSchedule]
  BS --> CB[calculateBudget]
  CB --> V{validateItinerary}
  V -->|통과| F[finalizeItinerary]
  V -->|실패, 재시도 한도 미만| RV[reviseItinerary]
  RV --> RT
  V -->|실패, 한도 도달| U
  F --> X([끝])
  U --> X
```

`parseRequest`는 교통비, 가장 저렴한 숙소, 기타 비용만 더한 최소 비용을 계산합니다. 이 값이 예산을 넘으면 재조정으로 해결할 수 없으므로 검색과 일정 생성 없이 `requestUserAdjustment`로 보냅니다. 가능한 예산을 막지 않도록 식사비는 넣지 않고, 이동 횟수로 요금을 매기는 수단은 하루 한 곳만 방문한다고 봅니다.

여행 조건은 그대로 두고 일부 날만 바꾸는 요청(`isPartialEdit`)은 재조정에서도 요청한 날만 고치고 숙소를 바꾸지 않습니다. 날을 정하지 않은 추가 요청이 그 날에 들어가지 않을 때만 다른 날에도 넣어 봅니다. 예산을 넘은 것이 원인이면 다른 날로 넓히지 않고, 요청한 날 안에서만 찾았다고 알립니다. 새 일정이나 여행 조건을 바꾸는 요청이 예산을 넘으면 여행 전체를 다시 짭니다.

재시도 한도는 `MAX_RETRY_COUNT`(기본 2)입니다. 실제 모드에서 LLM을 부르는 노드는 네 곳입니다.

| 노드                | 역할별 모델                 | 최대 호출                                                                |
| ------------------- | --------------------------- | ------------------------------------------------------------------------ |
| `parseRequest`      | `PARSE`(생성), `CHAT`(변경) | 1회. 조건 없는 버튼 동작과, 메모 없이 최소 비용이 예산을 넘는 생성은 0회 |
| `retrievePlaces`    | `PLANNER`                   | 시도마다 3회(검색 도구)                                                  |
| `generateItinerary` | `PLANNER`                   | 시도마다 4회(계산 도구 3회 + 최종 답)                                    |
| `reviseItinerary`   | `REVISION`                  | 재조정마다 1회                                                           |

통신 오류로 다시 보내는 요청은 이 횟수에 포함하지 않았습니다. 방문지를 바꿀 필요가 없는 변경은 `retrievePlaces`와 `generateItinerary`에서 LLM을 부르지 않습니다.

핵심 원칙: LLM은 **후보 ID와 이유**만 고르고(`Draft`), 시간·요금·검증은 결정적인 코드(`engine`)가 담당합니다. 검색 결과에 없는 ID는 `schedule`에서 차단됩니다.

## 요청 흐름

```mermaid
sequenceDiagram
  participant B as 브라우저
  participant A as API
  participant G as Graph
  B->>A: GET /api/config
  A-->>B: 설정 (로그인이 꺼져 있으면 세션 쿠키도)
  B->>A: POST /api/travel/generate
  A->>A: Zod 검증, busy 잠금
  A->>A: 변경이면 저장소에서 그래프 상태 읽기
  A->>G: runTrip(emit, committed)
  loop 노드 실행
    G-->>A: emit(log)
    A-->>B: {"type":"log"}
  end
  G-->>A: Trip, 확정 상태
  A->>A: 저장소에 저장
  A-->>B: {"type":"result"}
  B->>A: POST /api/travel/revise (threadId)
  A-->>B: 로그 … 결과 (previousItinerary 포함)
```

## 로그인

`LOGIN_USERS`와 `LOGIN_SECRET`이 둘 다 비어 있으면 꺼져 있고, 브라우저마다 받은 세션 쿠키로 일정을 나눕니다. 켜면 두 곳에서 확인합니다.

| 상태                      | 화면                           | API                                  |
| ------------------------- | ------------------------------ | ------------------------------------ |
| 꺼짐                      | 그대로 엶                      | 그대로 처리                          |
| 켜짐, 로그인함            | 그대로 엶                      | 그 ID의 일정으로 처리                |
| 켜짐, 로그인하지 않음     | `/login?next=원래 주소`로 보냄 | 401 `{ error, loginRequired: true }` |
| 하나만 있거나 형식이 틀림 | `/login`까지 모두 503          | 503                                  |

- `src/proxy.ts`: 화면과 API 앞에서 먼저 막습니다. `_next/`의 정적 파일, 아이콘, 그림 한 장, `/login`, `POST /api/login`만 로그인 없이 통과합니다.
- `src/app/api/[...path]/route.ts`: proxy를 믿지 않고 모든 요청에서 다시 확인합니다.
- 비밀번호: scrypt 해시만 환경 변수에 둡니다. 없는 ID도 같은 계산을 하고 같은 답을 줍니다.
- 쿠키: `ID.만료 시각.서명`이며 30일 동안 씁니다. 서명에 그 계정의 salt와 해시가 들어가므로 비밀번호를 바꾸면 이전 쿠키가 풀립니다. 서버에 로그인 목록을 두지 않아 로그아웃은 그 브라우저의 쿠키만 지웁니다.
- 일정: 세션 쿠키 값 대신 ID에서 만든 이름으로 저장합니다. 세션 쿠키에 그 이름을 넣어도 받지 않습니다.
- 실패 제한: `src/lib/login-limit.ts`가 비밀번호를 계산하기 전에 시도를 먼저 셉니다. Redis를 쓰면 `tripmate:v1:login:`과 `tripmate:v1:login-lock:` 키에, 아니면 서버 메모리에 셉니다. Redis에 연결하지 못하면 맞는 비밀번호도 500으로 거절합니다.
- 접속 주소: `VERCEL`이 있을 때만 `x-real-ip`를 믿고, 그 밖에는 모두 한 주소로 셉니다.

## 배포와 장소 갱신

```mermaid
flowchart LR
  T[(TourAPI)] -->|매주 월요일| A[GitHub Actions<br/>받기 · 검사]
  A -->|통과하면 커밋| M[main]
  M -->|자동 배포| V[Vercel 빌드<br/>모델 · 색인 준비]
  V --> F[Vercel 함수<br/>실제 Claude · 로컬 임베딩]
  F <--> K[(Upstash Redis)]
  M -.->|직접 배포| R[Render 체험판<br/>Mock · 파일 저장]
```

- Vercel: `vercel.json`이 빌드 때 `search:prepare`로 모델과 색인을 만들고, `next.config.ts`가 이를 함수에 싣습니다. 함수는 300초에 강제로 멈추므로 앱은 4분 30초에 먼저 끝냅니다.
- 장소 갱신: `.github/workflows/update-places.yml`이 자료를 받아 개수와 Mock 일정 생성을 검사한 뒤 `main`에 커밋합니다. 실패하면 커밋하지 않으므로 기존 자료를 계속 씁니다.

## 일정 저장

`src/lib/store`가 파일과 Redis를 같은 모양(`TripStore`)으로 감쌉니다. 저장 방식은 `config()`의 `storage` 값으로 정합니다.

| `storage` | 조건                                                                     | 동작                                      |
| --------- | ------------------------------------------------------------------------ | ----------------------------------------- |
| `redis`   | Redis 주소와 토큰이 있음                                                 | Upstash Redis에 저장                      |
| `missing` | Redis 주소와 토큰 중 하나만 있음, 또는 Redis 변수가 없고 `VERCEL`이 있음 | 저장할 곳이 없어 생성 요청을 503으로 거절 |
| `file`    | 그 밖(내 PC, Render)                                                     | JSON 파일에 저장                          |

Vercel 함수는 `/tmp`에만 쓸 수 있고 그 내용도 오래 남지 않아 파일 저장을 쓰지 않습니다. `VERCEL`은 Vercel 프로젝트에서 시스템 환경 변수 사용이 켜져 있을 때만 들어옵니다.

### Redis 저장

- 변수: `KV_REST_API_URL`과 `KV_REST_API_TOKEN`을 읽고, 없으면 `UPSTASH_REDIS_REST_URL`과 `UPSTASH_REDIS_REST_TOKEN`을 읽습니다.
- 요청: 새 패키지 없이 `fetch`로 [REST API](https://upstash.com/docs/redis/features/restapi)를 부릅니다. 명령 하나는 `POST {url}`, 여러 개는 `/pipeline`, 한꺼번에 적용할 것은 `/multi-exec`에 JSON 배열로 보내고, 토큰은 `Authorization: Bearer` 헤더에 넣습니다. 응답은 `{ result }` 또는 `{ error }`입니다.
- 한도: 무료 요금제는 250MB, 월 명령 50만 건, 요청 한 건 10MB입니다. 파이프라인 안의 명령도 하나씩 셉니다.
- 일정: `trip:<세션>:<일정>`에 파일과 같은 형식을 gzip으로 줄여 넣습니다. 목록은 `trips:<세션>` 해시에 실행 요약만 따로 두고, 둘을 한 트랜잭션으로 씁니다. 키 이름은 모두 `tripmate:v1:`로 시작하고 세션(쿠키 값 또는 로그인한 ID)과 일정 ID는 해시만 씁니다. 만료 시간은 두지 않습니다.
- 잠금: 함수가 여러 개 떠도 세션당 1건, 전체 3건만 실행하도록 `lock:<세션>`과 `slot:<번호>`를 잡습니다. 함수가 강제로 멈춰도 310초 뒤 저절로 풀립니다.
- 저장 실패: 결과를 그 함수의 메모리에 두었다가 다시 저장합니다. 그사이 다른 함수가 같은 일정을 바꿨으면 덮어쓰지 않습니다.

### 파일 저장

`src/lib/store/file.ts`가 `src/lib/storage.ts`를 써서 일정 하나를 JSON 파일 하나로 저장합니다. 형식과 검증은 Redis와 함께 씁니다. 원본은 파일이고, 서버 메모리에는 목록과 아직 저장하지 못한 일정만 둡니다.

- 내용: 형식 버전, 화면용 실행 결과(`runs`), 다음 변경이 출발할 그래프 상태(`committed`). 대화로 받은 조건은 `committed`에만 있어 둘 다 필요합니다.
- LangGraph의 `MemorySaver`는 실행 한 번 동안만 씁니다. 실행이 끝나면 `takeCommitted`로 확정 상태를 꺼내 파일에 저장하고 메모리에서 지웁니다.
- 쓰기: 임시 파일에 모두 쓴 뒤 이름을 바꿉니다. 도중에 꺼져도 이전 파일이 남습니다.
- 읽기: 신뢰하지 않는 입력으로 보고 Zod로 검증합니다. 틀리면 그 파일만 건너뛰고 `storageWarnings`로 알립니다.
- 이름: 세션(쿠키 값 또는 로그인한 ID)과 일정 ID의 SHA-256 해시만 써서 값이 드러나거나 다른 경로를 가리키지 않습니다.
- 장소 정보도 함께 저장하므로 장소 자료가 바뀌어도 일정을 열 수 있습니다. 자료에서 사라진 곳이 있으면 변경 답변에서 알립니다.
