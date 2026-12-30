# TripMate AI

여행 조건을 넣으면 **실제 제주 장소로 날짜별 일정을 만들어 주는 AI**입니다. RAG 검색과 LangGraph가 어떻게 움직이는지 화면에서 직접 볼 수 있게 만든 교육용 프로젝트입니다.

**[체험판 열기](https://tripmate-ai-g9ye.onrender.com)** (무료 서버라 첫 접속은 1분쯤 걸릴 수 있습니다)

> 체험판은 **Mock 모드**입니다. 실제 제주 장소를 쓰지만 일정은 AI가 아닌 정해진 규칙으로 만들고 검색도 Mock입니다. 아래 화면은 **실제 Claude와 로컬 임베딩**으로 만든 결과입니다.

![2박 3일 일정 결과](docs/images/itinerary.png)

## 주요 기능

- **일정 만들기:** 날짜, 예산, 취향을 넣으면 이동 시간, 영업시간, 휴무일, 비용을 맞춘 1~7일 일정을 만듭니다.
- **채팅으로 바꾸기:** "둘째 날은 실내 위주로 바꿔줘"처럼 말하면 고치고, 전후를 비교해 줍니다. 마음에 드는 장소는 고정할 수 있습니다.
- **스스로 검사하기:** AI가 만든 일정을 프로그램이 검사합니다. 조건에 맞지 않으면 최대 2번 다시 만들고, 그래도 안 되면 안 된다고 알려 줍니다.
- **실제 장소 500곳:** 한국관광공사 TourAPI 자료를 쓰고, 공식 자료에 없는 값에는 "(추정)"을 붙입니다.

### RAG 검색 실험실

질문과 뜻이 비슷한 장소를 찾는 과정을 유사도, 최종 점수와 함께 보여 줍니다.

![RAG 검색 실험실](docs/images/rag-lab.png)

### LangGraph 실행 화면

AI가 일정을 만드는 10단계와 갈림길을 실시간으로 보여 줍니다. 단계를 누르면 입력, 출력, 이유를 볼 수 있습니다.

![LangGraph 실행 화면](docs/images/langgraph.png)

<details>
<summary>첫 화면과 모바일 화면</summary>

![첫 화면](docs/images/home.png)

<img src="docs/images/mobile.png" alt="모바일 일정 화면" width="300">

</details>

## 작동 방식

```mermaid
flowchart LR
  A[조건 해석] --> B[장소 검색<br/>RAG]
  B --> C[후보 정렬]
  C --> D[일정 초안<br/>Claude]
  D --> E[시간표와<br/>비용 계산]
  E --> F{조건 검사}
  F -->|통과| G[일정 완성]
  F -->|실패, 최대 2회| H[일정 수정]
  H --> B
  F -->|계속 실패| I[조건 조정 요청]
```

예산이 최소 비용보다 적으면 조건 해석 단계에서 바로 조정을 요청합니다. 자세한 구조는 [아키텍처](docs/ARCHITECTURE.md)에 있습니다.

## 확인한 결과

| 항목                                       | 결과                                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------- |
| 자동 테스트                                | 276건 중 274 통과, 0 실패, 2 건너뜀                                                 |
| 화면 테스트 (데스크톱, 모바일)             | 84건 모두 통과 (Mock 모드)                                                          |
| 실제 Claude 호출                           | 8회(생성 6, 채팅 수정 2) 모두 조건을 지킴. 이 중 생성 3회는 실제 장소와 로컬 임베딩 |
| 검색 정확도 (정답이 상위 5개 안에 든 비율) | 따로 남겨 둔 질문 20개 중 로컬 임베딩 18개, Mock 9개                                |

- 실제 Claude가 조건에 맞지 않는 일정을 스스로 고치는 과정은 8회 모두 첫 계획이 통과해 관찰하지 못했습니다. Mock과 가짜 LLM으로만 확인했습니다.
- 이동 시간은 직선거리로 계산한 추정치이고, 일정에 넣지 않은 끼니의 식비는 총액에 없습니다. 예약과 결제는 하지 않습니다.

측정 방법과 나머지 한계는 [테스트 보고](docs/TEST_REPORT.md)에 있습니다.

**사용 기술:** Next.js App Router · React · TypeScript · LangGraph · Claude(또는 OpenAI) · Transformers.js 로컬 임베딩 · Zod · React Flow · Playwright

## 설치와 실행 (Windows PowerShell)

Node.js 22 이상과 pnpm이 필요합니다.

```powershell
pnpm.cmd install --frozen-lockfile
Copy-Item .env.example .env.local
```

`.env.local`에서 아래 모드 중 하나를 고른 뒤 실행합니다.

```powershell
pnpm.cmd dev      # http://localhost:3000 (이 PC에서만 접속)
pnpm.cmd build; pnpm.cmd start
```

## 체험판 배포 (Render)

[체험판](https://tripmate-ai-g9ye.onrender.com)은 Render 무료 서버에서 Mock 모드로 실행합니다. `render.yaml`에 같은 설정이 있습니다. 실제 제주 장소 500곳을 쓰지만 일정은 AI가 아닌 정해진 규칙으로 만들고, 검색도 Mock입니다. API 키는 넣지 않습니다.

- 15분 동안 접속이 없으면 서버가 잠들고, 다음 첫 접속은 1분쯤 걸립니다.
- 서버가 잠들거나 다시 켜지면 저장한 일정이 사라집니다.
- `main`에 올려도 저절로 배포되지 않습니다. 매주 갱신하는 장소 자료도 Render 화면에서 직접 다시 배포해야 반영됩니다.

## Vercel 배포 (실제 Claude + 로컬 임베딩)

Vercel 무료(Hobby) 요금제에서 실제 Claude와 로컬 임베딩을 실행하고, 일정은 무료 Upstash Redis에 저장합니다. 빌드 명령과 서울 리전(`icn1`)은 `vercel.json`에 있고, 임베딩 모델과 장소 색인은 빌드할 때 만들어 함께 배포합니다. 화면 이름은 2026년 12월 공식 문서 기준입니다.

> **로그인을 켜지 않으면 주소를 아는 사람은 누구나 내 Claude 비용을 씁니다.** 아래 2번으로 막거나 [로그인](#로그인)을 켜고, Anthropic 콘솔에서 월 사용 한도도 정하세요.

1. **저장소 가져오기:** [vercel.com/new](https://vercel.com/new)에서 이 GitHub 저장소를 고릅니다. 목록에 없으면 **Adjust GitHub App Permissions**에서 권한을 줍니다. 키는 아직 넣지 않고 배포합니다.
2. **접속 막기:** 프로젝트의 **Deployment Protection**에서 [Vercel Authentication](https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication)을 켜고 **All Deployments**를 고릅니다. 무료입니다. 기본값인 Standard Protection은 운영 주소를 막지 않습니다. Vercel 계정이 없는 사람도 쓰게 하려면 [로그인](#로그인)을 먼저 켜고 다시 배포한 뒤, 시크릿 창에서 로그인 화면이 나오는지 확인하고 이 보호를 끕니다.
3. **Redis 연결:** [Upstash for Redis](https://vercel.com/marketplace/upstash/upstash-kv)에서 **Install**을 누르고 **Free** 요금제로 만든 뒤, 이 프로젝트의 Production에 연결합니다. `KV_REST_API_URL`과 `KV_REST_API_TOKEN`이 저절로 들어옵니다.
4. **환경 변수:** 프로젝트의 [Environment Variables](https://vercel.com/docs/environment-variables/managing-environment-variables)에서 아래 값을 Production에 넣습니다. `ANTHROPIC_API_KEY`는 이 화면에서 직접 입력하고 종류를 **Secret**으로 고릅니다. 같은 화면의 **Enable access to System Environment Variables**도 켜져 있어야 앱이 Vercel에서 실행 중인지 압니다.
5. **다시 배포:** **Deployments**에서 맨 위 배포의 `…` 메뉴를 열고 **Redeploy**를 누릅니다. 변수를 넣거나 바꾸면 [다시 배포해야](https://vercel.com/docs/deployments/managing-deployments#redeploy-a-project) 적용됩니다. 그 뒤로는 `main`이 바뀔 때마다 저절로 배포됩니다. 매주 장소를 [자동 갱신](#장소-자료)하는 커밋도 포함됩니다.

```dotenv
LLM_PROVIDER=anthropic
EMBEDDING_PROVIDER=local
PLACE_DATA=tour
ENABLE_MOCK_MODE=false
ENABLE_MOCK_SEARCH=false
ENABLE_DEBUG_MODE=true
```

| 무료 한도                                                      | 내용                                                                                                                                |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| [Vercel Hobby](https://vercel.com/docs/plans/hobby)            | 월 CPU 4시간, 메모리 360GB-시간, 함수 호출 100만 건. 함수 하나는 2GB, 300초까지. 넘으면 배포가 멈출 수 있고 저절로 풀리지 않습니다. |
| [Upstash Free](https://upstash.com/docs/redis/overall/billing) | 250MB, 월 명령 50만 건, 월 전송량 10GB. 넘은 명령은 오류가 납니다.                                                                  |

- Hobby는 [개인적, 비상업적 용도](https://vercel.com/legal/terms)로만 쓸 수 있습니다.
- Upstash 무료 요금제는 카드가 필요 없습니다. Upstash 계정에 결제 수단을 등록하면 무료 데이터베이스가 유료 요금제로 바뀝니다. Vercel에서 설치할 때 카드를 요구하는지는 공식 문서에서 확인하지 못했으니, 요구하면 진행하지 말고 요금을 먼저 확인하세요.
- Upstash 무료 데이터베이스는 약 30일 동안 요청이 없으면 [삭제됩니다](https://upstash.com/docs/redis/help/faq). 그 전에 메일로 두 번 알리고 백업을 남깁니다.

## 실제 AI 버전 공유 (Cloudflare Tunnel)

실제 Claude와 로컬 임베딩은 내 PC에서 실행하고, 임시 주소로 다른 사람에게 보여 줍니다. 서버 비용, 카드, Cloudflare 계정이 필요 없습니다. Render 무료 서버는 메모리가 512MB라 검색 중 600MB쯤 쓰는 이 구성을 올릴 수 없습니다.

```powershell
winget install --id Cloudflare.cloudflared   # 처음 한 번
pnpm.cmd search:prepare                      # 처음 한 번: 임베딩 모델을 받고 장소를 색인
pnpm.cmd build; pnpm.cmd start               # 첫 번째 창
pnpm.cmd share                               # 두 번째 창: https://….trycloudflare.com 주소가 나옵니다
```

- **주소를 아는 사람은 누구나 내 Claude 비용을 씁니다.** [로그인](#로그인)을 켜거나 아는 사람에게만 알리고, Anthropic 콘솔에서 월 사용 한도를 정하세요.
- 정해진 이메일만 들어오게 하려면 `cloudflared tunnel --url http://localhost:3000 --allowed-mail 이메일`로 실행합니다.
- PC와 두 창이 켜져 있을 때만 열립니다. `share` 창에서 Ctrl+C를 누르면 바로 닫히고, 다시 실행하면 주소가 바뀝니다.
- [임시 주소](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)는 시험용이라 가동을 보장하지 않습니다.

## 실행 모드

| 모드                   | 일정 생성·채팅     | 장소 검색                      | 필요한 키                        | 비용         |
| ---------------------- | ------------------ | ------------------------------ | -------------------------------- | ------------ |
| 전체 Mock              | 정해진 규칙        | Mock 임베딩                    | 없음                             | 없음         |
| 실제 LLM + Mock 검색   | Claude 또는 OpenAI | Mock 임베딩                    | 고른 LLM의 키                    | LLM          |
| 실제 LLM + 로컬 임베딩 | Claude 또는 OpenAI | 내 PC에서 실행하는 임베딩 모델 | 고른 LLM의 키                    | LLM          |
| 전체 OpenAI·Claude API | Claude 또는 OpenAI | OpenAI 임베딩                  | 고른 LLM의 키 + `OPENAI_API_KEY` | LLM + 임베딩 |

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

**Claude + 로컬 임베딩**: OpenAI 키 없이 실제 벡터 검색을 합니다. 임베딩 모델은 서버 PC에서 실행하며 장소와 질문은 밖으로 보내지 않습니다.

```dotenv
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=발급받은_키
ENABLE_MOCK_MODE=false
ENABLE_MOCK_SEARCH=false
EMBEDDING_PROVIDER=local
ENABLE_DEBUG_MODE=true
```

처음에는 **개발자 모드의 "데이터 인덱싱"을 먼저 누르세요.** 모델 파일(약 135MB)을 huggingface.co에서 `.cache/models`로 내려받고 고른 장소 자료(예시 100곳 또는 실제 약 500곳)를 색인합니다. `pnpm.cmd search:prepare`로 미리 해 둘 수도 있습니다. 건너뛰면 내려받기가 첫 일정 생성 중에 일어나 실행 제한 4분 30초에 포함됩니다. 한 번 받은 뒤에는 인터넷 없이 불러옵니다. 내려받기에 실패하면 원인을 알려 주며 다시 누르면 재시도합니다. Mock으로 바꾸지는 않습니다.

**OpenAI 임베딩**: `EMBEDDING_PROVIDER=openai`(기본값)로 두고 `OPENAI_API_KEY`를 추가합니다. Anthropic은 임베딩 API를 제공하지 않습니다. LLM도 OpenAI로 쓰려면 `LLM_PROVIDER=openai`로 바꿉니다.

- 키가 없다고 Mock으로 자동 전환되지 않습니다. 필요한 키가 빠지면 요청은 503으로 거절되고, 빠진 키를 알려 줍니다.
- `LLM_PROVIDER`는 `anthropic`이나 `openai`, Mock 설정은 `true`나 `false`만 쓸 수 있습니다. 대소문자와 앞뒤 공백은 무시하고, 비우면 기본값을 씁니다. 다른 값이면 LLM을 호출하지 않고 503으로 어떤 변수가 잘못됐는지 알려 줍니다.
- **실제 모드는 요청할 때마다 비용이 듭니다.** 일정 생성 한 번에 LLM을 최대 8회, 재조정 2회까지 가면 최대 24회 호출합니다(통신 오류 재시도 제외). 브라우저를 닫아도 진행 중인 실행은 끝까지 가고, 4분 30초를 넘으면 LLM 호출까지 중단합니다. 사용한 토큰은 개발자 모드의 노드 로그에서 볼 수 있습니다.

## 환경 변수

| 이름                                                 | 기본값                            | 설명                                                                               |
| ---------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------- |
| `LLM_PROVIDER`                                       | `openai`                          | 일정 생성과 채팅에 쓸 LLM: `anthropic` 또는 `openai`                               |
| `ANTHROPIC_API_KEY`                                  | 없음                              | 서버 전용. `LLM_PROVIDER=anthropic`일 때 필요합니다.                               |
| `ANTHROPIC_MODEL`                                    | `claude-opus-5-6`                 | Claude 공통 모델                                                                   |
| `ANTHROPIC_PARSE_MODEL`                              | `ANTHROPIC_MODEL`                 | 요청 해석                                                                          |
| `ANTHROPIC_PLANNER_MODEL`                            | `ANTHROPIC_MODEL`                 | 장소 검색 도구 호출, 일정 생성                                                     |
| `ANTHROPIC_REVISION_MODEL`                           | `ANTHROPIC_MODEL`                 | 일정 재조정                                                                        |
| `ANTHROPIC_CHAT_MODEL`                               | `ANTHROPIC_MODEL`                 | 대화 변경 해석                                                                     |
| `OPENAI_API_KEY`                                     | 없음                              | 서버 전용. `LLM_PROVIDER=openai`이거나 실제 검색을 쓸 때 필요합니다.               |
| `OPENAI_MODEL`                                       | `gpt-4.1-mini`                    | OpenAI 공통 모델                                                                   |
| `OPENAI_PARSE_MODEL`                                 | `OPENAI_MODEL`                    | 요청 해석                                                                          |
| `OPENAI_PLANNER_MODEL`                               | `OPENAI_MODEL`                    | 장소 검색 도구 호출, 일정 생성                                                     |
| `OPENAI_REVISION_MODEL`                              | `OPENAI_MODEL`                    | 일정 재조정                                                                        |
| `OPENAI_CHAT_MODEL`                                  | `OPENAI_MODEL`                    | 대화 변경 해석                                                                     |
| `EMBEDDING_PROVIDER`                                 | `openai`                          | 실제 검색의 임베딩: `local` 또는 `openai`. `ENABLE_MOCK_SEARCH=true`가 우선합니다. |
| `LOCAL_EMBEDDING_MODEL`                              | `Xenova/multilingual-e5-small`    | `local`에서 쓸 모델                                                                |
| `OPENAI_EMBEDDING_MODEL`                             | `text-embedding-3-small`          | `openai`에서 쓸 임베딩 모델                                                        |
| `RAG_TOP_K`                                          | `20`                              | 검색 후보 수                                                                       |
| `MAX_RETRY_COUNT`                                    | `2`                               | 재조정 한도                                                                        |
| `ENABLE_DEBUG_MODE`                                  | `false` (`.env.example`은 `true`) | 검색 실험실, 상세 로그                                                             |
| `ENABLE_MOCK_MODE`                                   | `false`                           | `true`이면 LLM과 검색을 모두 Mock으로 실행                                         |
| `ENABLE_MOCK_SEARCH`                                 | `false`                           | `true`이면 검색 임베딩만 Mock으로 실행                                             |
| `TRIP_DATA_DIR`                                      | `.data`                           | 만든 일정을 저장할 폴더                                                            |
| `KV_REST_API_URL`                                    | 없음                              | Upstash Redis REST 주소. 토큰과 함께 넣으면 일정을 파일 대신 Redis에 저장합니다.   |
| `KV_REST_API_TOKEN`                                  | 없음                              | 서버 전용. Upstash Redis REST 토큰                                                 |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | 없음                              | 위 두 변수가 없을 때 대신 읽는 이름                                                |
| `LOGIN_USERS`                                        | 없음                              | 서버 전용. 로그인 계정 목록. [로그인](#로그인)의 명령으로 만듭니다.                |
| `LOGIN_SECRET`                                       | 없음                              | 서버 전용. 로그인 쿠키를 서명하는 32자 이상의 무작위 값                            |
| `PLACE_DATA`                                         | `sample`                          | 장소 자료: `sample`(예시 100곳) 또는 `tour`(TourAPI에서 받은 실제 장소)            |
| `TOUR_API_KEY`                                       | 없음                              | `pnpm places:update`에서만 씁니다. 앱 실행에는 필요 없습니다.                      |

역할별 모델은 비워 두면 고른 LLM의 공통 모델을 사용합니다. `MAX_RETRY_COUNT`는 0~5 범위로 제한됩니다.

값을 바꾸면 서버를 다시 시작하세요. `.env.local`은 git에서 제외됩니다. 키를 코드, 문서, 로그, 화면 캡처에 넣지 마세요.

## 로그인

회원가입 없이, 미리 만든 ID로만 들어오게 합니다. `LOGIN_USERS`와 `LOGIN_SECRET`을 둘 다 비워 두면 꺼져 있고 누구나 쓸 수 있습니다.

1. 사람마다 다른 ID로 계정을 만듭니다. ID는 영문 소문자나 숫자로 시작하는 2~32자이고 소문자, 숫자, `_`, `-`만 씁니다.

   ```powershell
   pnpm.cmd logins:create --out .work/logins minsu jiwoo
   ```

2. `logins.txt`에는 ID와 비밀번호가 있습니다. 각자에게 자기 것만 전하고 파일은 지우거나 안전한 곳에 보관하세요. 비밀번호를 다시 알아낼 방법은 없습니다.
3. `logins.env`의 두 줄을 배포 환경 변수(Vercel은 종류를 **Secret**으로) 또는 `.env.local`에 넣고, 다시 배포하거나 서버를 다시 시작합니다.

명령은 비밀번호를 화면에 출력하지 않습니다. git에서 제외되지 않는 위치에는 저장하지 않고, 이미 있는 파일은 덮어쓰지 않습니다.

- **설정 오류:** 둘 중 하나만 있거나 형식이 틀리면 열어 두지 않고 화면과 API를 모두 503으로 막습니다. 계정은 `ID:salt:해시`를 쉼표로 이은 값이고 공백을 넣지 않습니다. `LOGIN_SECRET`은 32자 이상입니다.
- **일정:** 브라우저가 아니라 ID를 따라갑니다. 어느 기기에서든 같은 일정이 보이고, 비밀번호나 `LOGIN_SECRET`을 바꿔도 남습니다. 로그인을 켜기 전에 브라우저에 만든 일정은 옮겨지지 않습니다.
- **유지 기간:** 30일입니다. 계정을 빼거나 비밀번호를 바꾸면 그 사람의 로그인이, `LOGIN_SECRET`을 바꾸면 모두의 로그인이 풀립니다. 로그아웃은 그 브라우저의 쿠키만 지웁니다.
- **실패 제한:** 같은 접속 주소에서 한 ID를 10분 안에 5번 틀리면 그 ID를, ID와 관계없이 20번 틀리면 모든 ID를 10분 동안 막습니다. 다른 접속 주소에는 영향이 없습니다. 횟수는 Redis를 쓰면 여러 서버가 함께 세고, 아니면 서버 메모리에서 셉니다.
- **Vercel이 아닌 곳:** 접속 주소를 믿을 수 없어 모두 한 주소로 셉니다. 누군가 계속 틀리면 다른 사람도 10분 동안 로그인하지 못할 수 있습니다. 이미 로그인한 사람은 그대로 씁니다.

## 장소 자료

기본값 `PLACE_DATA=sample`은 교육용 예시 100곳을 씁니다. 실제 제주 장소를 쓰려면 한국관광공사 [국문 관광정보 서비스(TourAPI)](https://www.data.go.kr/data/15101578/openapi.do)에서 자료를 받아 둡니다.

1. 공공데이터포털에서 활용신청을 하고 일반 인증키를 `.env.local`의 `TOUR_API_KEY`에 넣습니다. Encoding과 Decoding 어느 형태든 됩니다.
2. `pnpm places:update`를 실행합니다. Node.js 22.9 이상이 필요합니다.
3. `PLACE_DATA=tour`로 바꾸고 서버를 다시 시작합니다.

앱은 실행 중에 TourAPI를 부르지 않고 `src/data/tour-places.json`만 읽습니다. `PLACE_DATA=tour`인데 이 파일이 없으면 예시 자료로 바꾸지 않고 요청을 거절합니다.

**받는 양**: 관광지 125, 음식점 135, 카페 75, 체험 55, 실내 55, 숙소 55로 500곳이 목표입니다. 비짓제주 인기점수가 높고 이용 시간, 휴무, 요금 정보가 충실한 곳을 먼저 고르며, 이미 많이 고른 지역과 숙소 요금대는 순위를 낮춥니다. 한도는 기능별 하루 1,000건이며 명령은 950건에서 멈춥니다. 받은 응답은 `.cache/tour`에 있어서 중간에 멈추면 같은 명령으로 이어서 받습니다. 400곳보다 적게 모이면 기존 파일을 바꾸지 않습니다.

**자동 갱신**: GitHub Actions(`.github/workflows/update-places.yml`)가 매주 월요일 새벽 4시쯤 장소를 새로 받아 검사한 뒤 `main`에 저장합니다. Vercel에 연결했다면 바로 다시 배포됩니다. 저장소의 Settings > Secrets and variables > Actions에 `TOUR_API_KEY`를 넣어야 하며, Actions 탭의 Run workflow로 직접 실행할 수도 있습니다. 기존 자료에 있던 곳은 그대로 두고 빈자리만 새 장소로 채웁니다. 폐업·휴업 표시나 주소 오류 같은 제외 규칙에 걸린 곳과 목록에서 사라진 곳은 빠집니다. 목록에는 있는데 상세 정보만 받지 못한 기존 장소는 이전 자료(확인일 포함)를 그대로 남기고, 그 이름과 수를 실행 기록에 남깁니다. 추가·삭제된 장소 이름은 실행 기록에 남습니다. 400곳보다 적거나, 분류마다 목표의 80%를 채우지 못하거나, 새 자료로 Mock 일정을 만들지 못하면 기존 자료를 그대로 둡니다. 확인일이 매번 바뀌므로 성공하면 거의 매주 커밋이 생깁니다. 저장소에 60일 동안 활동이 없으면 GitHub가 예약을 끌 수 있습니다.

**넣지 않는 곳**: 폐업·휴업 표시가 있는 곳, 주소와 좌표가 맞지 않는 곳, 중복, 일부 계절만 여는 곳, 우도처럼 배로만 가는 섬(이동 시간을 계산할 수 없음), 올레길 코스, 골프장, 야영장, 주점, 공연장, 시장이 아닌 쇼핑 매장.

**공식 자료와 추정값**: 공식 자료에 없거나 하나로 정할 수 없는 값은 `scripts/tour/kinds.ts`의 분류별 기준으로 추정하고 `estimated`에 적습니다. 원문은 `officialInfo`에 남깁니다.

| 값                        | 해석                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 이용 시간                 | 계절·요일별로 다르면 모두 겹치는 시간, 쉬는 시간이 있으면 앞뒤 중 긴 쪽만 씁니다. 입장 마감에 맞춰 닫는 시각을 당깁니다.                                          |
| 휴무                      | 요일만 `closedWeekdays`에 넣습니다. "둘째 화요일"처럼 일부 주만 쉬어도 그 요일을 모두 피합니다. 명절과 특정 날짜 휴무는 일정에 반영하지 않으니 원문을 확인하세요. |
| 요금                      | 단체·도민·할인 요금을 뺀 성인·어린이 요금입니다. 음식점 가격은 공식 자료에 없어 모두 추정입니다. 객실 요금은 가장 싼 객실의 가장 비싼 시기 요금입니다.            |
| 체류 시간, 실내·우천 여부 | 공식 자료에 거의 없어 대부분 추정입니다.                                                                                                                          |

장소 정보의 출처는 한국관광공사 TourAPI입니다. 고르는 순서에만 쓰는 인기점수는 [제주관광공사 VISIT JEJU 콘텐츠](https://www.data.go.kr/data/15049999/fileData.do)(2026년 3월 기준, 이용허락범위 제한 없음)이며, `scripts/tour/popularity.json`에 TourAPI 번호별 점수만 담았습니다. 새 파일을 받으면 `pnpm.cmd exec tsx scripts/tour/make-popularity.ts <CSV> .cache/tour`로 다시 만듭니다. 사진은 이용 조건이 따로 있어 받지 않습니다.

## API와 세션 흐름

[로그인](#로그인)을 켰다면 먼저 `POST /api/login`에 `{ id, password }`를 보냅니다. 성공하면 `{ "ok": true, "user": "..." }`와 `tripmate_login` 쿠키(HttpOnly, SameSite=Strict, HTTPS에서는 Secure, 30일)를 받습니다. `POST /api/logout`은 쿠키를 지웁니다. 로그인하지 않은 요청은 화면이면 `/login?next=원래 경로`로 이동하고, API면 `{ "error": "...", "loginRequired": true }`와 401을 받습니다.

1. `GET /api/config`: 로그인한 ID(`user`, 로그인이 꺼져 있으면 `null`), 설정, 실행 이력(`history`), 저장 문제 안내(`storageWarnings`)를 받고, `tripmate` 세션 쿠키(HttpOnly, SameSite=Strict, 1년)가 발급됩니다. 로그인하면 이 쿠키를 쓰지 않습니다.
2. `POST /api/travel/generate`: 여행 조건을 보냅니다. 응답은 NDJSON 스트림입니다.
3. `POST /api/travel/revise` 또는 `POST /api/chat`: `{ threadId, action, message, placeId? }`. `action`은 `chat | lock | unlock | delete | replace`입니다.
4. `GET /api/travel/:threadId`, `GET /api/workflow/:runId`: 같은 세션에서만 조회됩니다(`workflow`는 debug 전용).
5. `DELETE /api/travel/:threadId`: 일정 하나를 이력까지 지웁니다. 성공하면 `{ "ok": true }`입니다.
6. debug 전용: `GET /api/knowledge`, `POST /api/knowledge/index`, `POST /api/search`.

NDJSON은 한 줄에 JSON 하나입니다.

```json
{"type":"log","log":{"nodeName":"retrievePlaces","status":"running"}}
{"type":"result","trip":{"threadId":"...","isValid":true}}
```

실패하면 마지막 줄이 `{"type":"error","error":"..."}`입니다. HTTP 200이어도 마지막 줄의 `type`을 확인해야 합니다.

| 상태 | 의미                                                                                         |
| ---- | -------------------------------------------------------------------------------------------- |
| 400  | 입력 검증 실패                                                                               |
| 401  | 로그인 필요(`loginRequired`), ID나 비밀번호가 틀림, 세션 없음·만료                           |
| 403  | 다른 Origin, 또는 debug 꺼짐                                                                 |
| 404  | 경로 없음, 해당 세션의 여행 아님                                                             |
| 409  | 같은 세션의 요청이 진행 중                                                                   |
| 429  | 서버 전체에서 일정 3개를 이미 실행 중, 또는 로그인을 너무 많이 틀림(`Retry-After`초 뒤 가능) |
| 500  | 저장된 일정이 깨졌거나 저장 폴더 또는 Redis를 쓸 수 없음                                     |
| 502  | 검색·인덱싱 중 API 오류                                                                      |
| 503  | 고른 LLM이나 검색에 필요한 키 없음, LLM·Mock·로그인 설정값 오류, 또는 일정을 저장할 곳 없음  |

### 일정 저장

저장 위치는 환경 변수로 정해집니다.

| 실행하는 곳                                   | 저장 위치                                 |
| --------------------------------------------- | ----------------------------------------- |
| Redis 주소와 토큰이 모두 있음                 | Upstash Redis                             |
| 둘 중 하나만 있거나, Redis 변수가 없는 Vercel | 저장할 곳이 없어 일정 생성을 503으로 거절 |
| 그 밖(내 PC, Render)                          | 파일                                      |

어느 쪽이든 서버를 껐다 켜거나 다시 배포해도 일정이 남고, 대화로 이어서 바꿀 수 있습니다. 단, Render 무료 서버는 파일을 보존하지 않습니다.

- 어느 일정이 내 것인지는 로그인한 ID로 정하고, 로그인이 꺼져 있으면 브라우저 쿠키로 정합니다. 이때는 쿠키를 지우거나 다른 브라우저로 열면 저장된 일정이 있어도 목록에 나오지 않습니다.
- 일정은 자동으로 지우지 않습니다. 일정마다 최근 실행 3건만 로그와 검색 원본을 남기고, 그 이전 실행은 일정과 비용만 남깁니다.
- 여행 조건과 메모를 앱에서 따로 암호화하지 않고 저장합니다. API 키와 쿠키 값은 넣지 않습니다.
- 저장하지 못하면 결과와 함께 이유를 알립니다. 결과는 그 서버의 메모리에만 남습니다. 내 PC에서는 서버를 끄기 전에 문제를 해결하고 새로고침하면 다시 저장합니다. Vercel에서는 다른 서버로 연결되면 보이지 않을 수 있으니 필요한 내용을 바로 적어 두세요.
- 깨진 일정은 지우지 않고 알리며, 나머지 일정은 그대로 쓸 수 있습니다.
- **파일 저장:** `.data/trips` 아래에 일정 하나당 파일 하나이고 git에는 올라가지 않습니다. 백업하려면 서버를 끄고 `.data` 폴더를 복사하세요. 여러 서버가 같은 폴더를 함께 쓰는 것은 지원하지 않습니다.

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
