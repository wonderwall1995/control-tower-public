# Control Tower

24시간 돌아가는 테스트 시스템·테스트 아키텍트 구축 시스템의 프로젝트 진행 관측기·관리기·실행기를 지향하는 WebUI.
현재는 완전 알파 단계로, UI를 먼저 구축하고 사용하면서 필요한 기능과 구조를 구체화한다.
첫 연결 대상은 같은 하네스 아래의 `test-architect`와 `api-factory`다.

## 실행

Node.js 26과 pnpm 12.23.0으로 확인했다. 프로젝트 소유자 계정에서 실행한다.

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

브라우저에서 <http://127.0.0.1:5173>을 연다. `pnpm dev` 하나로 Vite UI와 API를 함께 실행하고 Ctrl+C로 함께 종료한다. UI 수정은 즉시 반영되며 API 코드를 수정하면 명령을 재시작한다.
`pnpm dev`는 Docker의 DB(PostgreSQL)와 Grafana 컨테이너도 함께 켠다(첫 실행은 이미지를 내려받는다). Docker가 없어도 실행되며 그때 로그는 파일에 저장되고 실행 기록은 꺼진다. API 문서는 `/api/docs`. 상세 [docs/db.md](docs/db.md).
개별 실행이 필요하면 `pnpm api`와 `pnpm dev:ui`를 사용한다. 빌드 결과 확인은 `pnpm build` 후 `pnpm start`로 <http://127.0.0.1:4310>에서 할 수 있다.
API는 4310, Vite는 5173 포트를 사용한다. 별도 worktree에서 `pnpm dev`를 실행하면 자기 포트와 DB를 자동으로 쓰므로 동시에 켤 수 있다. 주소는 실행할 때 출력된다. 직접 정하려면 `CONTROL_TOWER_PORT`·`CONTROL_TOWER_UI_PORT`를 설정한다. 상세 [docs/db.md](docs/db.md#worktree).

## 알파 방향과 예상 구조

사용자가 잠든 동안에도 돌아가는 테스트 시스템을 다루는 UI를 목표로 한다.
관측·관리·실행 화면을 먼저 발전시키면서 필요한 백엔드와 연결 방식을 정한다.
Grafana를 활용할 계획이며 연동 방식과 데이터 소스는 아직 정하지 않았다.
아래는 목표 관계도이며 현재 구현된 구성도가 아니다.

```mermaid
flowchart LR
  User[사용자] --> UI[Control Tower UI]
  UI --> Observe[프로젝트 진행 관측]
  UI --> Manage[작업·프로젝트 관리]
  UI --> Execute[실행·조율]
  Observe --> Projects[test-architect · api-factory · 후속 프로젝트]
  Manage -. 향후 설계 .-> Runtime[24시간 테스트·아키텍트 구축 시스템]
  Execute -. 향후 설계 .-> Runtime
  Runtime -. 상태·실행 결과 .-> Observe
  Runtime -. 관측 데이터 .-> Grafana[Grafana]
  Grafana -. 관측 화면 연계 방식 미정 .-> UI
```

두 프로젝트의 읽기 전용 API·수집기 연결은 유지한다. 화면은 사용자 요청으로 Overview를 비우고 사이드바부터 다시 구성 중이다. 상시 실행 엔진·실행 제어·Grafana 연결은 이후 UI 요구에 맞춰 구체화한다.

## 표시 정보

기본 UI·버튼·툴팁은 Pretendard, 브랜드·패널/대화상자 제목은 양진체를 사용한다.
폰트 원본·라이선스를 `packages/web/src/assets/fonts/`에 포함해 로컬에서 제공한다. [Pretendard 공식](https://github.com/orioncactus/pretendard), [양진체 제작자](https://www.supernovice.org/font/) 참조.
공작새 깃털은 기본120개를 균일하게 분포시키고, 약20% 겹침을 목표로 실제 윤곽의 중복을 줄였다. 크기40%·불규칙 회전 유지, 반복 영역244×640px.
`python scripts/generate-feather-layout.py`로 재생성한다(깃털 SVG 배치·CSS 반복 크기만 갱신).
2px 격자 추정치는 배경 채움99.3%, 전체 중복 면적18.0%, 가장 많이 겹치는 한 쌍21.7%다. 실제 브라우저 픽셀 검증과는 다르다.

Control-Tower Header 아래 `Status` 그룹에 `Hook Status`·`API Status` 버튼을 둔다.
버튼은 16px 글자·30px 높이이며 검은 글자와 밝은 녹색 배경을 사용한다. 클릭하면 신호 범위 상세를 연다.
그룹은 `SidebarPanel` 공통 컴포넌트로 반투명 Bloom 외곽 → 배경 패널 → 내부 제목(13pt) → 개별 버튼을 함께 감싼다. Status가 첫 그룹의 디자인 기준이며 향후 그룹도 같은 컴포넌트를 사용한다.
Hook Status는 보관된 훅 로그와 수집원 상태를 연다. 별도 Logs 그룹의 Project Logs에서 작업·훅·시스템 로그를 함께 조회한다. API는 현재 화면의 `/api/projects` 응답 확인 중/수신/실패를 표시한다.
API 응답 수신은 전체 시스템 정상이나 지속적인 건강 검사를 뜻하지 않는다.

개발 모드(`pnpm dev`)에서는 사이드바 맨 아래에 **Inspector** 버튼이 표시된다.
켜고 UI에 마우스를 올리면 영역 강조와 고정 ID·짧은 설명·HTML 태그를 확인할 수 있다.
클릭하면 ID만 클립보드에 복사하며 원래 클릭 동작은 중지한다. Tab으로 이동한 버튼·입력은 Enter/Space로 ID를 복사할 수 있다.
Inspector 버튼을 다시 누르거나 Esc로 종료한다. 복사 실패는 안내하며, 프로덕션 빌드에는 Inspector 도구가 포함되지 않는다.
예: `sidebar.brand`, `sidebar.brand.icon`, `sidebar.brand.name`, `overview`.
UI 변경 요청 시 이 ID를 함께 전달한다.

- Overview는 헤더·통계·프로젝트 카드·작업·검증·푸터를 모두 비웠다.
- 사이드바는 좌측 상단 아이콘과 `Control-Tower`, Status·Logs 패널, 맨 아래 Inspector(개발 전용)를 표시한다.
- 브랜드는 상하 패딩 3px의 `sidebar.header`로 묶는다. Header 아래 `sidebar.body`에는 큰 공작새 깃털 SVG 패턴을 반복하고 `sidebar-action` 프레임으로 버튼을 감싼다. Header는 단색으로 둔다.
- WORKSPACE·프로젝트 현황 메뉴·CONNECTED PROJECTS·두 프로젝트 현황 표시는 제거했다.
- `useProjectConnection` 훅이 기존 `/api/projects` 연결과 수집 데이터·로딩·오류 상태를 유지하며 화면에는 표시하지 않는다.

화면 진입 시 기존 API를 호출한다. Git 원격 조회나 프로젝트 테스트 실행을 자동 수행하지 않는다.
변경 항목 수는 Git porcelain 출력의 항목 수이며 디렉터리 단위 미추적 항목도 포함한다.

## 구성과 범위

- pnpm workspace. 스크립트·`node_modules`·tsconfig·Vite 설정은 root에서만 관리하고(`shamefullyHoist`), 런타임 의존성은 각 패키지 package.json에 선언한다.
- `packages/server` 코어·API(웹에 의존하지 않음), `packages/web` 화면, `packages/shared` 계약·타입, `packages/app` 데스크톱 앱([안내](packages/app/README.md)), 병합한 기능은 레이어 안 기능 폴더(tc: `packages/server/tc`·`packages/web/src/tc`·데이터 `data/tc`, 원본 문서 [docs/legacy/tc-to-json](docs/legacy/tc-to-json/README.md)). 위치·의존 규칙은 [docs/structure.md](docs/structure.md).
- API Factory: Header 오른쪽 공장 아이콘(Safe-room 문 왼쪽)으로 `/api-factory`. github-app·Hermes가 `POST /api/api-factory/events`(Bearer 수신 토큰: Settings › API, 비어 있으면 `CONTROL_TOWER_FACTORY_TOKEN`)로 보낸 머지 변경을 대기열에 쌓고, 화면에서 실행하면 영향 분석과 Claude Code 작업 명세를 만든다. 작동 상태·로그도 같은 화면. CLI는 `pnpm api-factory <명령>`. 상세 [docs/api-factory.md](docs/api-factory.md).
- TC: Overview Header 좌측의 `TC`로 `/tc` 페이지로 이동한다. tc-to-json 작업대 전체(JSON Suite·Spread Sheets·Health·Coverage·규칙 영향·수정안, TC 관리(저장·불러오기·내보내기))가 같은 웹·같은 포트에서 동작하고, API는 `/api/tc/*`다. tc의 토큰·Origin·시트 보호·충돌·이력 가드는 그대로이며 Host 제한은 control-tower 서버 입구에서 한다. 스타일은 `@scope`로 서로 섞이지 않게 나눴다. tc CLI는 `pnpm tc <명령>`. 패키지 간 import는 `@control-tower/*` 이름을 쓴다.
- React·TypeScript·Vite 화면, Node.js 표준 HTTP API 서버
- API 경로: `GET /api/projects`, `/api/tc/*`(tc 작업대, 토큰 필요), `GET /api/logs`, `GET /api/logs/sources`, 토큰 설정 시 `POST /api/logs`
- 루프백 바인딩·Host 제한·기존 프로젝트 쓰기 거부·파일 경로 제한. 로그 입력만 서버 토큰으로 허용한다.
- 원본 프로젝트는 읽기 전용이고 수집 로그는 PostgreSQL(`log` 스키마, DB가 없으면 `.local/logs/`)에 보관한다. 다중 사용자·원격 공개 배포는 구현하지 않았다.
- GitHub Worker 대기 이벤트의 읽기 전용 로그 연결은 환경 설정 시 사용할 수 있으며, 실제 배포 연결·PR 복제·Hermes 실행 연동은 미구현이다.
- 실행 명령·인증값·원격 URL·파일 diff는 수집하지 않는다. 작업 제목은 화면에 노출되므로 공유 시 주의한다.
- 샌드박스와 저장소 소유자가 다르면 Git이 차단될 수 있다. 일반 사용자 계정으로 실행하며 전역 safe.directory 예외를 추가하지 않는다.

## 검증

공통 로그의 구조·입력 계약·연결 설정·수집 한계는 [docs/logging.md](docs/logging.md)를 참고한다. 로그 기반은 UI와 독립적이며 새 저장소는 LogStore 구현으로 교체할 수 있다.

`pnpm build`, `pnpm test`, `pnpm audit --audit-level moderate`.
서버 실행 상태에서 `node --test packages/server/http.smoke.ts`로 HTTP 응답·거부 경계를 확인한다.
등록 자동 검사: `python ../../scripts/harness.py verify .`.

하네스 보안 스캐너는 TypeScript SAST·pnpm 의존성 어댑터 미지원으로 실패한다.
별도 pnpm audit 통과가 이 미지원 결과를 대체하지 않는다. 브라우저 시각 검수는 미실행이다.

구성 참고: [React의 Vite 안내](https://react.dev/learn/build-a-react-app-from-scratch), [Vite 안내](https://vite.dev/guide/).
