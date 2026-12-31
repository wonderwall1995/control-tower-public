# Control Tower

**수동 테스트의 커버리지를 설명하기 위한 QA 프레임워크입니다.**

흩어진 제품 정보를 같은 언어(JSON · YAML)로 옮기고 서로 연결해, "얼마나 테스트해야 하는가"와 "어디가 비어 있는가"를 다룹니다. 현재는 알파 단계이며 로컬에서 실행합니다.

- [설치와 실행](#설치와-실행)
- [문제의식](#문제의식)
- [접근](#접근)
- [기능 매뉴얼](#기능-매뉴얼)
- [저장소 구조](#저장소-구조)
- [계획](#계획)
- [데이터와 보안](#데이터와-보안)

<details>
<summary><h2>설치와 실행</h2></summary>

### 1. 준비

| 도구 | 버전 | 필요 여부 |
|---|---|---|
| Git | | 필수 |
| Node.js | 26 | 필수 |
| pnpm | 12.23.0 | 필수 |
| Docker | | 실행 이력, Git-tracker, Grafana, API 테스트 격리 실행에 사용 |

### 2. 내려받아 설치

```powershell
git clone https://github.com/wonderwall1995/control-tower-public.git
cd control-tower-public
pnpm install --frozen-lockfile
```

### 3. TC 설정 파일 만들기

`data/tc/tc-to-json.config.json`을 만듭니다. 아래 내용이면 시트 연결 전에도 견본 TC(Web 41건, App 45건)를 바로 볼 수 있습니다. 이 파일은 Git에서 제외됩니다.

```json
{
  "provider": { "type": "file", "path": "local-sheet.json" },
  "idColumn": "ID",
  "columns": ["ID", "대분류", "중분류", "소분류", "사전 조건", "동작", "기대 결과", "테스트데이터", "결과", "비고", "맥락", "환경"],
  "axes": ["대분류", "중분류", "소분류", "환경"],
  "contextColumn": "맥락",
  "dataDir": ".",
  "sources": [
    { "key": "Web", "sheet": "Web" },
    { "key": "App", "sheet": "App" }
  ]
}
```

### 4. 실행

개발 모드:

```powershell
pnpm dev
```

브라우저에서 <http://127.0.0.1:5173>을 엽니다. Docker가 있으면 PostgreSQL과 Grafana도 함께 시작합니다. `Ctrl+C`로 화면과 API 서버를 종료하며, 컨테이너는 계속 실행됩니다.

빌드해서 실행:

```powershell
pnpm build
pnpm start
```

브라우저에서 <http://127.0.0.1:4310>을 엽니다.

### 5. 실행 직후 해 볼 수 있는 것

| 순서 | 화면 | 할 일 |
|---|---|---|
| 1 | `KT` | 왼쪽 `웹데모.public`에서 `bank_accounts.csv`를 열고, `Tagging`에서 `balance` 용어 노트를 확인합니다. |
| 2 | `TC` | `JSON Suite`에서 `Web`을 골라 표를 보고, `Coverage`에서 TC가 0인 조합을 확인합니다. |

### 6. 연결을 추가해 확장하기

`CT` 화면의 `Settings`에 연결 정보를 입력합니다.

| 연결 | 열리는 기능 |
|---|---|
| GitHub 토큰 | `BP` 저장소 가져오기, `GT` PR 기록, `SC` 저장소 점검 |
| Docker | 실행 이력, Git-tracker, Grafana, API 테스트 격리 실행 |
| Google 서비스 계정 | `TC`와 Google Sheets 연동 |
| 제품 DB 주소 | `KT`의 DB 테이블 내려받기 |
| Claude Code 로그인 | API 테스트 생성, AI 보안 검토 (사용량 발생) |

Google Sheets를 연결할 때는 3단계 파일의 `provider`를 아래처럼 바꿉니다. 키 파일은 저장소 밖에 둡니다.

```json
"provider": {
  "type": "sheets",
  "spreadsheetId": "<스프레드시트 ID>",
  "keyFile": "<서비스 계정 키 파일 경로>"
}
```

화면 비교(`RD`)는 비교할 제품의 Playwright 테스트에서 캡처를 수집한 뒤 사용합니다. 순서는 [packages/rd/README.md](packages/rd/README.md)에 있습니다.

### 자주 쓰는 명령

| 명령 | 용도 |
|---|---|
| `pnpm dev` | 개발 모드 실행 |
| `pnpm build` · `pnpm start` | 빌드 · 실행 |
| `pnpm db:up` · `pnpm db:down` | PostgreSQL 시작 · 중지 |
| `pnpm tc` | TC 동기화 명령 안내 |
| `pnpm rd` | 화면 비교 CLI 안내 |
| `pnpm app` | 데스크톱 앱 ([packages/app](packages/app/README.md)) |

</details>

## 문제의식

수동 테스트에도 테스트 커버리지가 필요하다고 생각했습니다. 하지만 범위는 늘 "이 기능"과 "저 기능" 같은 말로만 설명됐습니다. 얼마나 테스트해야 하는지 설계를 잡고 진행해도, 다른 사람에게는 동작의 수나 TC의 행(row) 수로 말할 수밖에 없었습니다. 이 프로젝트는 여기서 생기는 **의사소통과 업무 측량의 문제**를 다룹니다.

## 접근

코드의 범위와 디자인 · 기획의 명세를 묶으려 하면, 둘이 같은 언어를 쓰지 않는다는 문제가 나타납니다.

| 정보 | 원래 형태 |
|---|---|
| 디자인 | SVG, XML, PNG |
| 코드 | 프로그래밍 언어 (해석이 필요) |
| 명세 | 사람의 글 |
| 테스트케이스 | 스프레드시트의 행 |

"같은 언어를 사용하면 되지 않을까?"가 출발점입니다. 각 기능은 결과를 JSON · YAML 또는 Markdown 문서로 남기고, 다른 기능이 그 문서를 읽습니다.

```mermaid
flowchart LR
  DB[(DB · CSV)] --> KT[Key-tagger<br/>제품 용어]
  UI[화면] --> RD[Rusty-design<br/>화면 수치]
  MD[설계 · 결정 문서] --> SR[Safe-room<br/>근거]
  Sheet[Google Sheets] --> TC[Testcase-to-JSON<br/>테스트케이스]
  SR -- 태그 · 핀 --> KT
  Code[제품 코드] --> BP[Blue-Print<br/>기능의 뜻]
  KT --> BP
  RD --> BP
  SR --> BP
  TC --> BP
  BP --> Cov[테스트 커버리지]
```

## 기능 매뉴얼

상단 탭에서 기능을 엽니다: `CT` `TC` `KT` `RD` `GT` `BP` `SC`. Safe-room과 API Factory는 오른쪽 위 아이콘으로 엽니다.

### 제품 문서

제품 안에서 생기는 프로젝트의 맥락과 기능의 맥락을 담습니다.

#### Key-tagger (`/key-tagger`)

DB 테이블의 컬럼 하나하나는 사실상 도메인 용어입니다. 그 용어의 뜻이 사람마다 다른 문제를 해결합니다.

1. CSV를 열거나 DB에서 테이블을 내려받습니다.
2. 컬럼 후보를 골라 정의, 값의 의미, 키워드를 적습니다.
3. 확인한 노트는 `확인됨`으로 바꿉니다.
4. 필요하면 CED(Context Enrichment Docs, Markdown)로 내보냅니다.

저장 위치: `data/key-tagger/docs/keyinfo/<제품>/`

<img src="assets/readme/key-tagger.png" width="680" alt="Key-tagger의 balance 용어 노트: 정의, 키워드, 출현 컬럼">

`balance` 용어 하나에 정의와 키워드, 출현 컬럼 두 개를 함께 남긴 화면입니다.

#### Rusty-design (`/rd`)

눈으로 놓치기 쉬운 화면 차이를 다룹니다.

1. 제품의 Playwright 테스트에서 화면 구조와 스크린샷을 수집합니다. 방법은 [packages/rd/README.md](packages/rd/README.md)를 참고합니다.
2. QA 화면에서 기준(Golden)과 대상을 고릅니다.
3. 요소의 이동 · 크기 변화와 픽셀 차이를 수치로 확인합니다.

<img src="assets/readme/rusty-design.png" width="680" alt="Rusty-design 비교: 로그인 제목이 잘린 결함과 위치, 크기 변화 수치">

시연용 결함 예시입니다. "로그인"이 "로"로 잘린 것을 크기 `63×28 → 30×28`로 보여 줍니다.

#### Safe-room (`/safe-room`)

문서가 파편화되어 떠도는 문제를 해결합니다.

- 제품 문서와 품질 문서를 나누고, 문서 사이의 연관성을 남깁니다.
- 문서를 노드 관계도로 보고, 질문에 해당하는 원문과 줄 번호를 조회합니다.
- 태그한 내용과 핀으로 고정한 문장은 Key-tagger에서 노트(JSON)로 만듭니다. 원문이 바뀌면 다시 확인하라고 알립니다.

### 테스트 문서

#### Testcase-to-JSON (`/tc`)

테스트케이스를 행과 동작의 개수로만 말하게 되는 문제를 다룹니다. Google Spreadsheet의 행 하나를 JSON 파일 하나로 관리해, Control Tower의 다른 문서와 관계를 만들 수 있게 합니다.

- 저장 위치: `data/tc/sources/<Suite>/tcs/<ID>.json`
- **Spread Sheets**: 시트를 읽어 `현재 JSON에 적용`으로 반영합니다. 서버 API와 CLI는 양방향 동기화를 지원합니다.
- **Health**: 참조 오류, 변경 이력, 시트와의 차이를 바탕으로 다시 검토할 TC를 분류합니다.
- **Coverage**: 두 분류를 교차해 TC가 없는 조합을 보여 줍니다. 0인 칸은 누락 후보이며 판단은 사람이 합니다.
- **규칙 영향 · 수정안**: 규칙이 바뀌면 관련 TC를 찾아 수정 전후를 비교하고, 승인한 것만 반영합니다.

**시트의 한 행**

| ID | 대분류 | 중분류 | 소분류 | 사전 조건 | 동작 | 기대 결과 | 테스트데이터 |
|---|---|---|---|---|---|---|---|
| TC-0002 | 로그인 페이지 | 회원가입 | 중복 확인 | 성, 이름, 연락처, 비밀번호는 중복 가능 | 1. 회원가입 Text 버튼을 클릭한다.<br>2. TC-0001 에서 사용한 아이디를 기입한다.<br>3. 그 외 정보를 임의로 기입하고 [회원가입]을 클릭한다. | 1. 회원가입 실패 - '이미 사용 중인 사용자 ID입니다' 알림 표기<br>2. 기입한 값이 유지된다. | username |

**같은 행의 JSON** (`data/tc/sources/Web/tcs/TC-0002.json`)

```json
{
  "schemaVersion": 1,
  "id": "TC-0002",
  "fields": {
    "ID": "TC-0002",
    "대분류": "로그인 페이지",
    "중분류": "회원가입",
    "소분류": "중복 확인",
    "사전 조건": "성, 이름, 연락처, 비밀번호는 중복 가능",
    "동작": "1. 회원가입 Text 버튼을 클릭한다.\n2. TC-0001 에서 사용한 아이디를 기입한다.\n3. 그 외 정보를 임의로 기입하고 [회원가입]을 클릭한다.",
    "기대 결과": "1. 회원가입 실패 - '이미 사용 중인 사용자 ID입니다' 알림 표기\n2. 기입한 값이 유지된다.",
    "테스트데이터": "username",
    "결과": "",
    "평가": "",
    "환경": "",
    "비고": "",
    "맥락": ""
  }
}
```

열 이름이 그대로 `fields`의 키가 됩니다. `맥락` 필드에는 다른 문서와의 연결을 적습니다.

파일이 JSON이므로 Claude Code, Codex, Antigravity 같은 코딩 도구를 **번역가**로 씁니다. 번역과 제안은 도구가, 결정은 QA가 합니다.

```powershell
pnpm tc <명령>
```

### 테스트 범위

#### Blue-Print (`/blue-print`)

얼마나 테스트해야 하는지 모르는 문제를 해결하기 위한 기능입니다. 코드 구간이 가진 **기능적 의미**를 이 제품만의 주석처럼 남기고, 그 주석을 다시 제품 문서로 씁니다.

1. GitHub 저장소를 가져와 파일을 탐색합니다.
2. 코드 구간을 **파편**으로 보관하고 청사진 주석을 답니다.
3. 파편에 실제 동작과 TC를 연결합니다. Key-tagger와 Rusty-design의 문서를 함께 참고합니다.
4. **분해도**에서 코드 범위 · 기획 · 테스트를 층으로 보고 빈 곳을 확인합니다.
5. 유지보수할 기능이 생기면 해당 부분만 골라, 새 문서와 테스트가 필요한 범위를 정합니다.

커버리지는 QA가 적은 동작과 TC 연결을 센 값입니다.

### 그 밖의 도구

| 기능 | 다루는 주제 |
|---|---|
| Control Tower (`/`) | 공통 설정, 실행 기록, 로그, Grafana, Doctor(진단) |
| Git-tracker (`/git-tracker`) | PR의 본문 · 리뷰 · 댓글 · 커밋을 시간순으로 보관하고 QA 메모를 로컬에 남깁니다. |
| Security-checker (`/security-checker`) | 저장소 설정과 보안 공지를 대상 커밋과 대조합니다. 판정 근거가 부족한 항목은 `미확인`으로 분류합니다. |
| API Factory (`/api-factory`) | 열린 PR의 영향을 받는 API 연산을 찾고 테스트를 격리된 Docker 환경에서 실행합니다. 실행은 사람이 시작합니다. |

## 저장소 구조

TypeScript 기반의 pnpm 워크스페이스입니다.

| 경로 | 내용 |
|---|---|
| `packages/web` | React · Vite 화면 |
| `packages/server` | Fastify API와 기능별 서버 코드 |
| `packages/shared` | 공통 타입 |
| `packages/rd` | 화면 비교 라이브러리 |
| `packages/app` | 데스크톱 앱 (Tauri) |
| `data/` | TC와 견본 데이터 |

설계와 구현에 Claude와 Codex를 사용했습니다. 글꼴의 출처와 라이선스는 [packages/web/src/assets/fonts](packages/web/src/assets/fonts/README.md)에 있습니다.

## 계획

다음 단계의 목표입니다.

- 산출한 테스트 커버리지를 기준으로 자동화 파이프라인을 계속 덧붙여 완성된 QA 프레임워크를 만듭니다.
- Hermes Agent가 전체 오케스트레이션을 맡습니다.

## 데이터와 보안

- 내 컴퓨터(`127.0.0.1`)에서 사용하는 로컬 도구입니다.
- Settings에 입력한 토큰은 `.local/`에 평문으로 저장되며 Git에서 제외됩니다.
