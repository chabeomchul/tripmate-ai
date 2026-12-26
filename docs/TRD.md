# TRD — 기술 요구사항

## 구성과 계약

| 영역 | 파일 | 계약 |
| --- | --- | --- |
| 타입·입력 스키마 | `src/types.ts` | `preferences`, `change`, `Trip`, `Log`, `nodes` |
| 설정 | `src/lib/config.ts` | `config()` |
| LLM 호출 | `src/lib/ai/models.ts` | `structured`, `structuredWithTools`, `toolLoop`, `publicError` |
| 계산·검증 | `src/lib/engine.ts` | `travel`, `schedule`, `budget`, `validate` |
| API | `src/app/api/[...path]/route.ts` | NDJSON, 세션 |
| 일정 저장 | `src/lib/storage.ts` | `readTrip`, `readTrips`, `writeTrip`, `deleteTrip`, `addRun` |
| RAG | `src/lib/rag/index.ts` | `places`, `ensureIndex()`, `search(opts)` |
| Graph | `src/lib/graph/index.ts` | `runTrip({input, sessionId, threadId, runId, emit, signal?, committed?})`, `takeCommitted()` |

## 입력 검증 (Zod)

- 목적지는 `제주도`, 여행 기간 1~7일, `dayStart < dayEnd`
- 성인 1~30, 아동 0~30, 예산은 양의 정수(최대 10억), 관심사 1개 이상
- 변경 요청: `chat`은 메시지 필수, 나머지 동작은 `placeId` 필수

## 계산 규칙 (engine)

- 이동: 구면거리 × 1.25 ÷ 속도(렌터카·택시 37, 대중교통 23, 도보 4 km/h). 고정 추가 시간은 렌터카·택시 5분, 대중교통 15분.
- 요금: `FREE`, `PER_PERSON`, `PER_ROOM_PER_NIGHT`, `PER_VEHICLE_PER_DAY`, `PER_GROUP`
- 교통비 추정: 렌터카 65,000원/일/5인, 택시 16,000원/구간/4인, 대중교통 성인 1,500원·아동 900원/구간. 예약 완료면 `transportPaid`.
- `total`은 예산에 포함한 항목, `gross`는 전체, `outstanding = gross - paid`
- 검증: 예산 초과, 숙소 누락·근거 없음, 기간·날짜, 빈 날짜, 검색 외 장소, 중복, 영업시간, 이동 시간, 종료 시각, 출발 여유, 고정 장소

알려진 단순화: 실제 도로·교통 상황, 요일별 휴무, 식사 시간대는 계산하지 않습니다. 공항이 아닌 출발·도착지는 장소 이름이 정확히 일치할 때만 위치를 알며, 아니면 공항 기준으로 추정하고 그 사실을 오류 목록에 남깁니다.

## LLM과 임베딩

- `config()`가 `LLM_PROVIDER`, `ENABLE_MOCK_MODE`, `ENABLE_MOCK_SEARCH`와 키 유무로 `provider`, `mock`, `mockSearch`, `configured`를 정합니다. 허용하지 않는 설정값이 있으면 `invalidSettings`에 변수 이름을 담고 `configured`를 거짓으로 둡니다. `configured`가 거짓이면 API는 503을 돌려줍니다.
- 필요한 키: LLM은 고른 provider의 키, 실제 검색은 `OPENAI_API_KEY`(Anthropic은 임베딩 API 없음). 전체 Mock은 키가 필요 없습니다.
- 모델: `ANTHROPIC_MODEL`(기본 `claude-opus-5-6`) 또는 `OPENAI_MODEL`(기본 `gpt-4.1-mini`). 뒤에 역할을 넣은 `*_PARSE_MODEL`, `*_PLANNER_MODEL`, `*_REVISION_MODEL`, `*_CHAT_MODEL`이 있으면 그 값을 우선합니다.
- Claude 호출: 응답 한도 16,000토큰(사고 포함), 제한 시간 180초, 도구 강제 없음. 지원 모델에서는 effort를 일정 생성·재조정 `medium`, 요청 해석 `low`로 보냅니다. OpenAI 호출의 제한 시간은 60초입니다.
- 재시도: 일시적 통신 오류는 호출마다 최대 2회 다시 시도합니다. 그래도 실패하면 Mock으로 대체하지 않고 실행을 오류로 끝냅니다. 마지막 오류에는 `publicError`로 정리한 원인만 담습니다.
- 제한 시간: 실행 하나는 5분까지입니다. 넘으면 `AbortSignal`로 진행 중인 LLM 호출을 중단하고 오류로 끝냅니다. 브라우저 연결이 끊긴 실행은 중단하지 않고 결과를 저장합니다.
- 잘린 응답, 거절, 스키마에 맞지 않는 응답은 성공으로 처리하지 않습니다.
- 비용: 실제 LLM과 임베딩은 과금됩니다. 노드별 최대 호출 수는 [ARCHITECTURE.md](ARCHITECTURE.md), 실제 토큰은 노드 로그의 `tokenUsage`에 있습니다.

## 비기능 요구

- API 키는 서버 환경 변수로만 사용. 여행 결과와 로그를 응답이나 파일로 직렬화할 때 OpenAI·Anthropic·TourAPI 키 문자열과 `apiKey`·`authorization`·`cookie`·`secret` 필드를 제거
- debug 꺼짐: 검색 실험실·지식 조회 403, 로그는 요약 필드만, 결과의 `context`·`executionLogs`·`raw` 비움
- 세션: HttpOnly 쿠키 1년, 유휴 24시간 뒤 메모리에서만 내리고 다음 요청 때 파일에서 다시 읽음, 동시 실행은 세션당 1건(409)·서버 전체 3건(429)
- 저장: `TRIP_DATA_DIR`(기본 `.data`) 아래 일정당 JSON 파일 하나, 형식 버전 1. 일정은 사용자가 지울 때까지 보존하고, 로그와 검색 원본은 일정마다 최근 실행 3건만 유지
- 저장 실패: 결과를 돌려주면서 `finalResponse`와 `storageWarnings`로 알림. 메모리에 두었다가 다음 `GET /api/config`나 같은 일정의 변경 때 다시 저장
