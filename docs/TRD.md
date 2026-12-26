# TRD — 기술 요구사항

## 구성과 계약

| 영역 | 파일 | 계약 |
| --- | --- | --- |
| 타입·입력 스키마 | `src/types.ts` | `preferences`, `change`, `Trip`, `Log`, `nodes` |
| 설정 | `src/lib/config.ts` | `config()` |
| 계산·검증 | `src/lib/engine.ts` | `travel`, `schedule`, `budget`, `validate` |
| API | `src/app/api/[...path]/route.ts` | NDJSON, 세션 |
| RAG | `src/lib/rag/index.ts` | `places`, `ensureIndex()`, `search(opts)` |
| Graph | `src/lib/graph/index.ts` | `runTrip({input, sessionId, threadId, runId, emit})` |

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

## 비기능 요구

- API 키는 서버 환경 변수로만 사용. 응답 직렬화에서 키 문자열과 `apiKey`·`authorization`·`cookie`·`secret` 필드를 제거
- debug 꺼짐: 검색 실험실·지식 조회 403, 로그는 요약 필드만, 결과의 `context`·`executionLogs`·`raw` 비움
- 세션: HttpOnly 쿠키, 유휴 24시간 정리, 실행 이력 25건, 세션당 동시 실행 1건
- 모델: `OPENAI_MODEL`, 역할별 `OPENAI_PARSE_MODEL` / `OPENAI_PLANNER_MODEL` / `OPENAI_REVISION_MODEL` / `OPENAI_CHAT_MODEL` (Graph 모듈 구현 대상)
