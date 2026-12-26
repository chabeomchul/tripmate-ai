# TripMate AI

제주 여행 일정을 만드는 **한국어 교육용 PoC**입니다. RAG 검색과 LangGraph 노드 흐름이 화면에서 어떻게 움직이는지 보여 주는 것이 목적이며, 예약·결제 서비스가 아닙니다. 장소 요금·영업시간은 샘플일 수 있고 이동 시간은 직선거리 기반 추정치입니다.

Next.js App Router · TypeScript · LangGraph · OpenAI · Zod

## 설치와 실행 (Windows PowerShell)

Node.js 22 이상과 pnpm이 필요합니다.

```powershell
pnpm.cmd install --frozen-lockfile
Copy-Item .env.example .env.local
```

API 키 없이 시연하려면 `.env.local`에 다음을 **명시**합니다.

```dotenv
ENABLE_MOCK_MODE=true
ENABLE_DEBUG_MODE=true
```

```powershell
pnpm.cmd dev      # http://localhost:3000
pnpm.cmd build; pnpm.cmd start
```

키가 없다고 Mock으로 자동 전환되지 않습니다. 키도 없고 `ENABLE_MOCK_MODE=true`도 아니면 요청은 503으로 거절됩니다. Mock 결과는 실제 LLM 품질을 보여 주지 않습니다.

## 환경 변수

| 이름 | 기본값 | 설명 |
| --- | --- | --- |
| `OPENAI_API_KEY` | 없음 | 서버 전용. `NEXT_PUBLIC_` 접두사를 붙이지 않습니다. |
| `OPENAI_MODEL` | `gpt-4.1-mini` | 공통 생성 모델 |
| `OPENAI_PARSE_MODEL` | `OPENAI_MODEL` | 요청 해석 |
| `OPENAI_PLANNER_MODEL` | `OPENAI_MODEL` | 일정 생성 |
| `OPENAI_REVISION_MODEL` | `OPENAI_MODEL` | 일정 재조정 |
| `OPENAI_CHAT_MODEL` | `OPENAI_MODEL` | 대화 변경 |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | 임베딩 |
| `RAG_TOP_K` | `20` | 검색 후보 수 |
| `MAX_RETRY_COUNT` | `2` | 재조정 한도 |
| `ENABLE_DEBUG_MODE` | `false` (`.env.example`은 `true`) | 검색 실험실, 상세 로그 |
| `ENABLE_MOCK_MODE` | `false` | `true`일 때만 Mock |

역할별 모델은 비워 두면 `OPENAI_MODEL`을 사용합니다. `MAX_RETRY_COUNT`는 0~5 범위로 제한됩니다.

`.env.local`은 git에서 제외됩니다. 키를 코드, 문서, 로그, 화면 캡처에 넣지 마세요.

## API와 세션 흐름

1. `GET /api/config`: 설정과 실행 이력을 받고, `tripmate` 세션 쿠키(HttpOnly, SameSite=Strict)가 발급됩니다.
2. `POST /api/travel/generate`: 여행 조건을 보냅니다. 응답은 NDJSON 스트림입니다.
3. `POST /api/travel/revise` 또는 `POST /api/chat`: `{ threadId, action, message, placeId? }`. `action`은 `chat | lock | unlock | delete | replace`입니다.
4. `GET /api/travel/:threadId`, `GET /api/workflow/:runId`: 같은 세션에서만 조회됩니다(`workflow`는 debug 전용).
5. debug 전용: `GET /api/knowledge`, `POST /api/knowledge/index`, `POST /api/search`.

NDJSON은 한 줄에 JSON 하나입니다.

```json
{"type":"log","log":{"nodeName":"retrievePlaces","status":"running"}}
{"type":"result","trip":{"threadId":"...","isValid":true}}
```

실패하면 마지막 줄이 `{"type":"error","error":"..."}`입니다. HTTP 200이어도 마지막 줄의 `type`을 확인해야 합니다.

| 상태 | 의미 |
| --- | --- |
| 400 | 입력 검증 실패 |
| 401 | 세션 없음·만료 |
| 403 | 다른 Origin, 또는 debug 꺼짐 |
| 404 | 경로 없음, 해당 세션의 여행 아님 |
| 409 | 같은 세션의 요청이 진행 중 |
| 502 | 검색·인덱싱 중 API 오류 |
| 503 | 키 없음, Mock 미지정 |

세션과 이력은 서버 메모리에만 있습니다. 서버를 재시작하면 사라지고, 여러 인스턴스 배포는 지원하지 않습니다.

## 테스트

```powershell
pnpm.cmd test        # engine · 계약 · RAG · Graph · Mock 통합
pnpm.cmd typecheck
pnpm.cmd lint
```

선택 실행:

```powershell
# 화면 E2E(데스크톱 1440x900, 모바일 390x844). 최초 1회 브라우저 설치
# Mock 서버를 3100 포트에 빌드·실행하고 끝나면 내립니다(Frontend 병합 후 실행).
pnpm.cmd exec playwright install chromium
pnpm.cmd exec playwright test -c tests/e2e

# 실제 API (과금 발생). .env.local에 키를 넣고 ENABLE_MOCK_MODE=false
$env:RUN_LIVE_API_TESTS="true"
pnpm.cmd exec tsx --env-file=.env.local --test tests/live.test.ts
Remove-Item Env:RUN_LIVE_API_TESTS
```

## 문서

- [PRD](docs/PRD.md) · [TRD](docs/TRD.md) · [ARCHITECTURE](docs/ARCHITECTURE.md)
- [DEMO 시나리오](docs/DEMO.md) · [테스트 보고](docs/TEST_REPORT.md)
