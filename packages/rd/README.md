# @wonderwall1995/control-tower-rd

control-tower RD(rusty-design)의 디자인 QA 라이브러리입니다. Playwright·Appium 테스트 중에 화면 구조와 스크린샷을 기록하고, 이전·PR·기획 화면과 헤드리스로 비교합니다. 편집기 화면은 control-tower의 RD 탭에 있고 이 패키지에는 없습니다.

## 설치

GitHub Packages(비공개)에서 받습니다. 테스트할 프로젝트의 `.npmrc`:

```ini
@wonderwall1995:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

```powershell
npm install -D @wonderwall1995/control-tower-rd
npx control-tower-rd init     # 설정·예제·.gitignore (기존 파일은 덮어쓰지 않음)
npx control-tower-rd doctor   # 설치·캡처 품질 진단(실패가 있으면 종료 1)
```

Node 24 이상. 픽셀 비교용 `pngjs@7.0.0`은 peerDependency입니다(npm 7+·pnpm은 자동 설치).

## 화면 기록

Playwright:

```ts
import { rustyCapture } from '@wonderwall1995/control-tower-rd/playwright';
await rustyCapture(page, { name: 'checkout@1440x900', mask: ['.today'] });
```

Appium(네이티브 앱, WebdriverIO):

```ts
import { rustyCapture } from '@wonderwall1995/control-tower-rd/appium';
await rustyCapture(driver, { name: 'signin@pixel7', mask: ['clock', { x: 0, y: 0, w: 1080, h: 80 }] });
```

page source(XML)와 스크린샷으로 같은 형식의 기록을 만듭니다. 색·글꼴은 XML에 없어 비어 있고 색 변화는 픽셀 비교가 잡습니다. 식별자는 Android `resource-id`(없으면 `content-desc`), iOS는 `label`과 다른 `name`입니다. Dart·Java·Python처럼 import할 수 없는 테스트는 XML과 PNG를 저장하고 `npx control-tower-rd qa app page.xml screen.png --name signin@pixel7`로 바꿉니다(Node 24 필요). Flutter는 `Semantics(identifier:)`가 `resource-id`가 되고 글자는 `content-desc`에서 읽습니다. Android 에뮬레이터에서 확인했고 iOS 실기와 WebView 화면은 지원 확인 대상이 아닙니다.

Cypress 연결은 보류 중이라 이 배포판에 없습니다.

`qa-captures/<이름>.json`(화면 구조)과 `.png`가 생깁니다. 제품 코드에는 아무것도 넣지 않습니다.

## 비교(CLI)

```powershell
npx control-tower-rd qa save --captures qa-captures      # main: 현재 커밋의 기준 화면 저장
npx control-tower-rd qa compare --captures qa-captures   # PR: merge-base 기준과 비교 → qa-report/
npx control-tower-rd qa run --captures qa-captures       # 위 둘 자동 선택
npx control-tower-rd qa --help
```

종료 코드: 0 정상, 1 차이 있음(`--fail-on-change`), 2 오류. 리포트 폴더는 control-tower RD 탭의 QA 모드에서 겹쳐 볼 수 있습니다.

## 라이브러리

| 경로 | 내용 |
| --- | --- |
| `@wonderwall1995/control-tower-rd` | 비교 엔진: `parseScreenRecord`·`compareRecords`·`renderMarkdownReport`·`lintScreen`·`classifyAgainstIntent`·`recordToDocument` 등 |
| `…/png` | PNG 입출력 `readPng`·`encodePng`(Node) |
| `…/core` | 디자인 문서 모델(`.rusty.json`) |
| `…/capture` | 브라우저 수집 함수 |
| `…/playwright` | Playwright 테스트 연결 |
| `…/appium` | Appium 네이티브 앱 화면 기록 |
| `…/fidelity` | 캡처→문서 변환 충실도 검사 |

```ts
import { compareRecords, parseScreenRecord, renderMarkdownReport } from '@wonderwall1995/control-tower-rd';
const result = compareRecords(parseScreenRecord(before), parseScreenRecord(after));
console.log(renderMarkdownReport(result));
```

기록 형식(`rusty-design/screen-record`)·설정 파일(`rusty-qa.config.json`)·기준 저장소(`.rusty/`)는 원본 rusty-design과 같습니다.

테스트 안에서 비교 결과를 리포트·트레이스 첨부로 남기는 예시(signin·main·settings)는 control-tower 저장소의 `packages/rd/examples/`에 있습니다.
