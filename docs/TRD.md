# TRD — 기술 요구사항

## 구성과 계약

| 영역             | 파일                             | 계약                                                                                                                                  |
| ---------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 타입·입력 스키마 | `src/types.ts`                   | `preferences`, `change`, `Trip`, `Log`, `nodes`                                                                                       |
| 설정             | `src/lib/config.ts`              | `config()`                                                                                                                            |
| LLM 호출         | `src/lib/ai/models.ts`           | `structured`, `structuredWithTools`, `toolLoop`, `publicError`                                                                        |
| 계산·검증        | `src/lib/engine.ts`              | `travel`, `schedule`, `budget`, `validate`                                                                                            |
| API              | `src/app/api/[...path]/route.ts` | NDJSON, 세션, 로그인 재확인. `POST /api/logout`은 로그인한 상태에서만 200과 쿠키 삭제, 로그인이 없거나 만료됐으면 401 `loginRequired` |
| 로그인 확인      | `src/proxy.ts`                   | 로그인하지 않은 화면은 `/login`으로, API는 401. 설정 오류는 503                                                                       |
| 로그인           | `src/lib/login.ts`               | 설정 읽기, 비밀번호 확인, 쿠키 서명과 확인, `loginSpace(id)`                                                                          |
| 로그인 실패 제한 | `src/lib/login-limit.ts`         | 10분 동안 주소와 ID별 5번, 주소별 20번                                                                                                |
| 일정 저장        | `src/lib/store/index.ts`         | `openStore()`이 돌려주는 `TripStore`(파일 또는 Redis)                                                                                 |
| 저장 형식        | `src/lib/storage.ts`             | `encodeTrip`, `decodeTrip`, `addRun`, 파일 읽기와 쓰기                                                                                |
| RAG              | `src/lib/rag/index.ts`           | `places`, `ensureIndex()`, `search(opts)`                                                                                             |
| Graph            | `src/lib/graph/index.ts`         | `runTrip({input, sessionId, threadId, runId, emit, signal?, committed?})`, `takeCommitted()`                                          |

## 입력 검증 (Zod)

- 목적지는 `제주도`, 여행 기간 1~7일, `dayStart < dayEnd`
- 성인 1~30, 아동 0~30, 예산은 양의 정수(최대 10억), 관심사 1개 이상
- 변경 요청: `chat`은 메시지 필수, 나머지 동작은 `placeId` 필수

## 계산 규칙 (engine)

- 이동: 구면거리 × 1.25 ÷ 속도(렌터카·택시 37, 대중교통 23, 도보 4 km/h). 고정 추가 시간은 렌터카·택시 5분, 대중교통 15분.
- 요금: `FREE`, `PER_PERSON`, `PER_ROOM_PER_NIGHT`, `PER_VEHICLE_PER_DAY`, `PER_GROUP`
- 교통비 추정: 렌터카 65,000원/일/5인, 택시 16,000원/구간/4인, 대중교통 성인 1,500원·아동 900원/구간. 예약 완료면 `transportPaid`.
- `total`은 예산에 포함한 항목, `gross`는 전체, `outstanding = gross - paid`
- 검증: 예산 초과, 숙소 누락·근거 없음, 기간·날짜, 빈 날짜, 검색 외 장소, 중복, 영업시간, 정기 휴무 요일, 이동 시간, 종료 시각, 출발 여유, 고정 장소

알려진 단순화: 실제 도로·교통 상황, 명절과 특정 날짜 휴무는 계산하지 않습니다. 공항이 아닌 출발·도착지는 장소 이름이 정확히 일치할 때만 위치를 알며, 아니면 공항 기준으로 추정하고 그 사실을 오류 목록에 남깁니다.

## LLM과 임베딩

- `config()`가 `LLM_PROVIDER`, `ENABLE_MOCK_MODE`, `ENABLE_MOCK_SEARCH`와 키 유무로 `provider`, `mock`, `mockSearch`, `configured`를 정합니다. 허용하지 않는 설정값이 있으면 `invalidSettings`에 변수 이름을 담고 `configured`를 거짓으로 둡니다. `configured`가 거짓이면 API는 503을 돌려줍니다.
- 필요한 키: LLM은 고른 provider의 키, `openai` 임베딩은 `OPENAI_API_KEY`(Anthropic은 임베딩 API 없음). `local` 임베딩과 전체 Mock은 검색에 키가 필요 없습니다.
- 모델: `ANTHROPIC_MODEL`(기본 `claude-opus-5-6`) 또는 `OPENAI_MODEL`(기본 `gpt-4.1-mini`). 뒤에 역할을 넣은 `*_PARSE_MODEL`, `*_PLANNER_MODEL`, `*_REVISION_MODEL`, `*_CHAT_MODEL`이 있으면 그 값을 우선합니다.
- Claude 호출: 응답 한도 16,000토큰(사고 포함), 제한 시간 180초, 도구 강제 없음. 지원 모델에서는 effort를 일정 생성·재조정 `medium`, 요청 해석 `low`로 보냅니다. OpenAI 호출의 제한 시간은 60초입니다.
- 재시도: 일시적 통신 오류는 호출마다 최대 2회 다시 시도합니다. 그래도 실패하면 Mock으로 대체하지 않고 실행을 오류로 끝냅니다. 마지막 오류에는 `publicError`로 정리한 원인만 담습니다.
- 제한 시간: 실행 하나는 4분 30초까지입니다. 넘으면 `AbortSignal`로 진행 중인 LLM 호출을 중단하고 오류로 끝냅니다. 브라우저 연결이 끊긴 실행은 중단하지 않고 결과를 저장합니다.
- 잘린 응답, 거절, 스키마에 맞지 않는 응답은 성공으로 처리하지 않습니다.
- 비용: 실제 LLM과 임베딩은 과금됩니다. 노드별 최대 호출 수는 [ARCHITECTURE.md](ARCHITECTURE.md), 실제 토큰은 노드 로그의 `tokenUsage`에 있습니다.

## 검색 임베딩

- `EMBEDDING_PROVIDER=local|openai`(기본 `openai`). `ENABLE_MOCK_SEARCH=true`가 우선하며, 실패해도 Mock으로 바꾸지 않습니다.
- 로컬: `@huggingface/transformers` 4.3.2(Apache-2.0)로 서버에서 실행합니다. 기본 모델 `Xenova/multilingual-e5-small`(원본 `intfloat/multilingual-e5-small`, MIT), revision `761b726d` 고정, 8비트 양자화 파일(118MB)과 토크나이저(17MB). 질문에 `query: `, 문서에 `passage: `를 붙이고 mean pooling 뒤 정규화합니다.
- 내려받는 곳은 huggingface.co뿐이며 인증 헤더는 지웁니다(실제 파일은 huggingface.co가 자사 CDN으로 넘길 수 있습니다). 장소와 질문은 밖으로 보내지 않습니다.
- `similarity`는 모델이 계산한 코사인 값 그대로입니다. e5는 좁은 범위(평가 질문 20개와 장소 100건에서 0.74~0.90)에 몰리므로 재정렬 가산점에 0.17을 곱합니다. 임계값을 직접 정할 때는 이 범위를 기준으로 하세요.
- `pnpm-workspace.yaml`에서 `onnxruntime-node`, `protobufjs`의 설치 스크립트는 실행하지 않습니다. Windows x64와 CPU 실행 파일은 패키지에 들어 있습니다.

### 모델 비교 (Hit Rate@5)

모델과 가중치 배율은 `src/data/rag-eval.json` 20문항으로만 정했고, holdout 20문항은 정한 뒤 한 번만 측정했습니다. holdout은 구현자가 직접 만들어 완전히 독립적이지는 않습니다.

| 검색                                               | 평가 raw | 평가 hits | holdout raw | holdout hits |
| -------------------------------------------------- | -------- | --------- | ----------- | ------------ |
| Mock                                               | 19/20    | 20/20     | 7/20        | 9/20         |
| multilingual-e5-small (선택)                       | 20/20    | 20/20     | 18/20       | 18/20        |
| paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0) | 10/20    | 15/20     | 측정 안 함  | 측정 안 함   |

Mock의 평가 수치는 이 20문항을 보고 조정한 결과라 실제보다 높습니다. 로컬 모델도 작은 모델이라 놓치는 표현이 있습니다. 예를 들어 "상어를 볼 수 있는 곳"은 아쿠아리움이 100건 중 26위입니다.

### 자원 사용 (Windows 10, 메모리 16GB PC에서 한 번씩 측정)

| 단계                                  | 시간                      | 프로세스 메모리 |
| ------------------------------------- | ------------------------- | --------------- |
| 모델 내려받기 + 불러오기              | 약 80초(회선에 따라 다름) | -               |
| 모델 불러오기(받은 뒤)                | 3~5초                     | 약 500MB        |
| 100건 첫 색인(불러오기 포함)          | 6.5초                     | 최대 약 650MB   |
| 재실행 색인(벡터 캐시, 불러오기 제외) | 0.1초                     | -               |
| 질문 1개 임베딩                       | 약 10ms                   | -               |

## 비기능 요구

- API 키는 서버 환경 변수로만 사용. 여행 결과와 로그를 응답이나 파일로 직렬화할 때 OpenAI·Anthropic·TourAPI 키와 `LOGIN_USERS`·`LOGIN_SECRET` 문자열, `apiKey`·`authorization`·`cookie`·`secret` 필드를 제거
- debug 꺼짐: 검색 실험실·지식 조회 403, 로그는 요약 필드만, 결과의 `context`·`executionLogs`·`raw` 비움
- 세션: 로그인이 꺼져 있으면 HttpOnly 쿠키 1년, 켜져 있으면 로그인한 ID. 동시 실행은 세션당 1건(409)·전체 3건(429)이며, Redis를 쓰면 여러 함수가 이 한도를 함께 셈. 파일 저장은 유휴 24시간 뒤 메모리에서만 내리고 다음 요청 때 파일에서 다시 읽음
- 로그인: 쿠키는 HttpOnly, SameSite=Strict, HTTPS에서 Secure, 30일. 비밀번호는 scrypt(N=16384, r=8, p=1) 해시로만 보관. 실패 제한을 넘으면 429와 `Retry-After`. 자세한 동작은 [ARCHITECTURE](ARCHITECTURE.md#로그인) 참고
- 저장 방식: `config()`의 `storage`가 `file`, `redis`, `missing` 중 하나. 조건은 [ARCHITECTURE](ARCHITECTURE.md#일정-저장) 참고
- 파일 저장: `TRIP_DATA_DIR`(기본 `.data`) 아래 일정당 JSON 파일 하나, 형식 버전 1
- 보존(파일과 Redis 공통): 일정은 사용자가 지울 때까지 보존하고, 로그와 검색 원본은 일정마다 최근 실행 3건만 유지
- 저장 실패: 결과를 돌려주면서 `finalResponse`와 `storageWarnings`로 알림. 메모리에 두었다가 다음 `GET /api/config`나 같은 일정의 변경 때 다시 저장
