# TripMate AI

제주 여행 일정을 만드는 **한국어 교육용 PoC**입니다. RAG 검색과 LangGraph 노드 흐름이 화면에서 어떻게 움직이는지 보여 주는 것이 목적이며, 예약·결제 서비스가 아닙니다. 장소 요금·영업시간은 샘플일 수 있고 이동 시간은 직선거리 기반 추정치입니다.

Next.js App Router · TypeScript · LangGraph · Claude 또는 OpenAI · Zod

## 설치와 실행 (Windows PowerShell)

Node.js 22 이상과 pnpm이 필요합니다.

```powershell
pnpm.cmd install --frozen-lockfile
Copy-Item .env.example .env.local
```

`.env.local`에서 아래 세 모드 중 하나를 고른 뒤 실행합니다.

```powershell
pnpm.cmd dev      # http://localhost:3000
pnpm.cmd build; pnpm.cmd start
```

## 실행 모드

| 모드 | 일정 생성·채팅 | 장소 검색 | 필요한 키 | 비용 |
| --- | --- | --- | --- | --- |
| 전체 Mock | 정해진 규칙 | Mock 임베딩 | 없음 | 없음 |
| 실제 LLM + Mock 검색 | Claude 또는 OpenAI | Mock 임베딩 | 고른 LLM의 키 | LLM |
| 전체 실제 | Claude 또는 OpenAI | OpenAI 임베딩 | 고른 LLM의 키 + `OPENAI_API_KEY` | LLM + 임베딩 |

**전체 Mock**: 키 없이 시연할 때 씁니다. 결과는 실제 LLM 품질을 보여 주지 않습니다.

```dotenv
ENABLE_MOCK_MODE=true
```

**Claude + Mock 검색**: Anthropic 키 하나로 실제 LLM을 볼 수 있습니다.

```dotenv
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=발급받은_키
ENABLE_MOCK_MODE=false
ENABLE_MOCK_SEARCH=true
```

**전체 실제**: 위 설정에서 `ENABLE_MOCK_SEARCH=false`로 바꾸고 `OPENAI_API_KEY`를 추가합니다. Anthropic은 임베딩 API를 제공하지 않아 검색 임베딩은 항상 OpenAI를 씁니다. LLM도 OpenAI로 쓰려면 `LLM_PROVIDER=openai`로 바꾸며, 이때는 `OPENAI_API_KEY`만 있으면 됩니다.

- 키가 없다고 Mock으로 자동 전환되지 않습니다. 필요한 키가 빠지면 요청은 503으로 거절되고, 빠진 키를 알려 줍니다.
- `LLM_PROVIDER`는 `anthropic`이나 `openai`, Mock 설정은 `true`나 `false`만 쓸 수 있습니다. 대소문자와 앞뒤 공백은 무시하고, 비우면 기본값을 씁니다. 다른 값이면 LLM을 호출하지 않고 503으로 어떤 변수가 잘못됐는지 알려 줍니다.
- **실제 모드는 요청할 때마다 비용이 듭니다.** 일정 생성 한 번에 LLM을 최대 8회, 재조정 2회까지 가면 최대 24회 호출합니다(통신 오류 재시도 제외). 브라우저를 닫아도 진행 중인 실행은 끝까지 가고, 5분을 넘으면 LLM 호출까지 중단합니다. 사용한 토큰은 개발자 모드의 노드 로그에서 볼 수 있습니다.

## 환경 변수

| 이름 | 기본값 | 설명 |
| --- | --- | --- |
| `LLM_PROVIDER` | `openai` | 일정 생성과 채팅에 쓸 LLM: `anthropic` 또는 `openai` |
| `ANTHROPIC_API_KEY` | 없음 | 서버 전용. `LLM_PROVIDER=anthropic`일 때 필요합니다. |
| `ANTHROPIC_MODEL` | `claude-opus-5-6` | Claude 공통 모델 |
| `ANTHROPIC_PARSE_MODEL` | `ANTHROPIC_MODEL` | 요청 해석 |
| `ANTHROPIC_PLANNER_MODEL` | `ANTHROPIC_MODEL` | 장소 검색 도구 호출, 일정 생성 |
| `ANTHROPIC_REVISION_MODEL` | `ANTHROPIC_MODEL` | 일정 재조정 |
| `ANTHROPIC_CHAT_MODEL` | `ANTHROPIC_MODEL` | 대화 변경 해석 |
| `OPENAI_API_KEY` | 없음 | 서버 전용. `LLM_PROVIDER=openai`이거나 실제 검색을 쓸 때 필요합니다. |
| `OPENAI_MODEL` | `gpt-4.1-mini` | OpenAI 공통 모델 |
| `OPENAI_PARSE_MODEL` | `OPENAI_MODEL` | 요청 해석 |
| `OPENAI_PLANNER_MODEL` | `OPENAI_MODEL` | 장소 검색 도구 호출, 일정 생성 |
| `OPENAI_REVISION_MODEL` | `OPENAI_MODEL` | 일정 재조정 |
| `OPENAI_CHAT_MODEL` | `OPENAI_MODEL` | 대화 변경 해석 |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | 실제 검색의 임베딩 |
| `RAG_TOP_K` | `20` | 검색 후보 수 |
| `MAX_RETRY_COUNT` | `2` | 재조정 한도 |
| `ENABLE_DEBUG_MODE` | `false` (`.env.example`은 `true`) | 검색 실험실, 상세 로그 |
| `ENABLE_MOCK_MODE` | `false` | `true`이면 LLM과 검색을 모두 Mock으로 실행 |
| `ENABLE_MOCK_SEARCH` | `false` | `true`이면 검색 임베딩만 Mock으로 실행 |
| `PLACE_DATA` | `sample` | 장소 자료: `sample`(교육용 예시 100곳) 또는 `tour`(TourAPI에서 받은 실제 장소) |
| `TOUR_API_KEY` | 없음 | `pnpm places:update`에서만 씁니다. 앱 실행에는 필요 없습니다. |

역할별 모델은 비워 두면 고른 LLM의 공통 모델을 사용합니다. `MAX_RETRY_COUNT`는 0~5 범위로 제한됩니다.

값을 바꾸면 서버를 다시 시작하세요. `.env.local`은 git에서 제외됩니다. 키를 코드, 문서, 로그, 화면 캡처에 넣지 마세요.

## 장소 자료

기본값 `PLACE_DATA=sample`은 교육용 예시 100곳을 씁니다. 실제 제주 장소를 쓰려면 한국관광공사 [국문 관광정보 서비스(TourAPI)](https://www.data.go.kr/data/15101578/openapi.do)에서 자료를 받아 둡니다.

1. 공공데이터포털에서 활용신청을 하고 일반 인증키를 `.env.local`의 `TOUR_API_KEY`에 넣습니다. Encoding과 Decoding 어느 형태든 됩니다.
2. `pnpm places:update`를 실행합니다. Node.js 22.9 이상이 필요합니다.
3. `PLACE_DATA=tour`로 바꾸고 서버를 다시 시작합니다.

앱은 실행 중에 TourAPI를 부르지 않고 `src/data/tour-places.json`만 읽습니다. `PLACE_DATA=tour`인데 이 파일이 없으면 예시 자료로 바꾸지 않고 요청을 거절합니다.

**받는 양**: 관광지 75, 음식점 70, 카페 45, 체험 35, 실내 35, 숙소 40으로 약 300곳이 목표입니다. 이용 시간, 휴무, 요금 정보가 충실한 곳을 먼저 고르고, 이미 많이 고른 지역은 순위를 낮춥니다. 한도는 기능별 하루 1,000건이며 명령은 950건에서 멈춥니다. 받은 응답은 `.cache/tour`에 있어서 중간에 멈추면 같은 명령으로 이어서 받습니다. 200곳보다 적게 모이면 기존 파일을 바꾸지 않습니다.

**넣지 않는 곳**: 폐업·휴업 표시가 있는 곳, 주소와 좌표가 맞지 않는 곳, 중복, 일부 계절만 여는 곳, 우도처럼 배로만 가는 섬(이동 시간을 계산할 수 없음), 올레길 코스, 골프장, 야영장, 주점, 공연장, 시장이 아닌 쇼핑 매장.

**공식 자료와 추정값**: 공식 자료에 없거나 하나로 정할 수 없는 값은 `scripts/tour/kinds.ts`의 분류별 기준으로 추정하고 `estimated`에 적습니다. 원문은 `officialInfo`에 남깁니다.

| 값 | 해석 |
| --- | --- |
| 이용 시간 | 계절·요일별로 다르면 모두 겹치는 시간, 쉬는 시간이 있으면 앞뒤 중 긴 쪽만 씁니다. 입장 마감에 맞춰 닫는 시각을 당깁니다. |
| 휴무 | 요일만 `closedWeekdays`에 넣습니다. "둘째 화요일"처럼 일부 주만 쉬어도 그 요일을 모두 피합니다. 명절과 특정 날짜 휴무는 일정에 반영하지 않으니 원문을 확인하세요. |
| 요금 | 단체·도민·할인 요금을 뺀 성인·어린이 요금입니다. 음식점 가격은 공식 자료에 없어 모두 추정입니다. 객실 요금은 가장 싼 객실의 가장 비싼 시기 요금입니다. |
| 체류 시간, 실내·우천 여부 | 공식 자료에 거의 없어 대부분 추정입니다. |

자료 출처는 한국관광공사 TourAPI입니다. 사진은 이용 조건이 따로 있어 받지 않습니다.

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
| 429 | 서버 전체에서 일정 3개를 이미 실행 중 |
| 502 | 검색·인덱싱 중 API 오류 |
| 503 | 고른 LLM이나 검색에 필요한 키 없음, 또는 LLM·Mock 설정값 오류 |

세션과 이력은 서버 메모리에만 있습니다. 서버를 재시작하면 사라지고, 여러 인스턴스 배포는 지원하지 않습니다.

## 테스트

```powershell
pnpm.cmd test        # engine · 계약 · RAG · Graph · Mock 통합
pnpm.cmd typecheck
pnpm.cmd lint
```

선택 실행:

```powershell
# 화면 E2E(데스크톱 1440x900, 모바일 390x844). Windows는 설치된 Edge를 쓰고, 그 밖에는 최초 1회 브라우저를 설치합니다
# Mock 서버를 3100 포트에 빌드·실행하고 끝나면 내립니다.
pnpm.cmd exec playwright install chromium
pnpm.cmd exec playwright test -c tests/e2e

# 실제 LLM으로 일정 1회 생성 (과금 발생). ENABLE_MOCK_MODE=false와 위 표의 키가 필요합니다.
# ENABLE_MOCK_SEARCH=true이면 검색 임베딩은 호출하지 않습니다.
$env:RUN_LIVE_API_TESTS="true"
pnpm.cmd exec tsx --env-file=.env.local --test tests/live.test.ts
Remove-Item Env:RUN_LIVE_API_TESTS
```

## 문서

- [PRD](docs/PRD.md) · [TRD](docs/TRD.md) · [ARCHITECTURE](docs/ARCHITECTURE.md)
- [DEMO 시나리오](docs/DEMO.md) · [테스트 보고](docs/TEST_REPORT.md)
