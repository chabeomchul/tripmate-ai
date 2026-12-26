# 아키텍처

> Graph·RAG·화면은 병렬 개발 중인 모듈입니다. 아래 노드 연결선은 **설계 의도**이며, 병합 후 실제 그래프와 대조해야 합니다. 노드 이름은 `src/types.ts`의 `nodes`가 기준입니다.

## 전체 구조

```mermaid
flowchart LR
  UI[브라우저 UI<br/>일정 · 검색 실험실 · 그래프 시각화]
  API[Route Handler<br/>세션 · Zod · NDJSON]
  G[LangGraph<br/>runTrip]
  R[RAG<br/>search · ensureIndex]
  E[engine<br/>일정 · 예산 · 검증]
  O[(OpenAI)]
  D[(장소 데이터<br/>임베딩 캐시)]

  UI -->|POST| API
  API -->|NDJSON log / result| UI
  API --> G
  API -->|debug| R
  G --> R
  G --> E
  G -->|실제 모드만| O
  R -->|실제 모드만| O
  R --> D
```

## 그래프 분기

```mermaid
flowchart TD
  S([시작]) --> P[parseRequest]
  P --> RT[retrievePlaces]
  RT --> RK[rankPlaces]
  RK --> GI[generateItinerary]
  GI --> BS[buildSchedule]
  BS --> CB[calculateBudget]
  CB --> V{validateItinerary}
  V -->|통과| F[finalizeItinerary]
  V -->|실패, 재시도 2회 미만| RV[reviseItinerary]
  RV --> BS
  V -->|실패, 한도 도달| U[requestUserAdjustment]
  F --> X([끝])
  U --> X
```

핵심 원칙: LLM은 **후보 ID와 이유**만 고르고(`Draft`), 시간·요금·검증은 결정적인 코드(`engine`)가 담당합니다. 검색 결과에 없는 ID는 `schedule`에서 차단됩니다.

## 요청 흐름

```mermaid
sequenceDiagram
  participant B as 브라우저
  participant A as API
  participant G as Graph
  B->>A: GET /api/config
  A-->>B: 세션 쿠키 + 설정
  B->>A: POST /api/travel/generate
  A->>A: Zod 검증, busy 잠금
  A->>G: runTrip(emit)
  loop 노드 실행
    G-->>A: emit(log)
    A-->>B: {"type":"log"}
  end
  G-->>A: Trip
  A-->>B: {"type":"result"}
  B->>A: POST /api/travel/revise (threadId)
  A-->>B: 로그 … 결과 (previousItinerary 포함)
```
