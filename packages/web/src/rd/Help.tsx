import { ui } from './ui.ts';
import { HelpOptOut } from '../help/FeatureHome.tsx';

// Help document (REQ-0085): every command and option here must exist in packages/rd; say what is not supported.
const INSTALL = `# control-tower 저장소에서: 설치 파일 만들기 → .local/rd/*.tgz
pnpm rd:pack

# 제품 저장소에서 (Node 24 이상, @playwright/test 또는 webdriverio 필요)
npm install -D <control-tower 경로>/.local/rd/wonderwall1995-control-tower-rd-0.1.0.tgz
npx control-tower-rd init      # Playwright용 설정·예제·.gitignore (기존 파일은 덮어쓰지 않음)
npx control-tower-rd doctor    # 설치·캡처 품질 진단`;

const CAPTURE = `import { test } from '@playwright/test';
import { rustyCapture } from '@wonderwall1995/control-tower-rd/playwright';

test('signin @rusty', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/signin');
    await rustyCapture(page, {
        name: 'signin@1280x800',     // 비교 단위이자 파일 이름 (영문·숫자 . _ @ -)
        mask: ['.today'],            // 비교에서 뺄 CSS 선택자
        idAttributes: ['data-qa'],   // data-testid보다 먼저 볼 식별자 속성
    });
});
// → qa-captures/signin@1280x800.json(화면 구조) + .png(전체 페이지)`;

const APPIUM = `// WebdriverIO 테스트 (NATIVE_APP 컨텍스트)
import { rustyCapture } from '@wonderwall1995/control-tower-rd/appium';

it('signin', async () => {
    await $('~signin').waitForDisplayed();                // 화면이 자리 잡은 뒤에 찍는다
    await rustyCapture(driver, {
        name: 'signin@pixel7',                            // 기기가 다르면 이름도 다르게
        mask: ['clock', { x: 0, y: 0, w: 1080, h: 80 }],  // 식별자 또는 화면 좌표 상자(상태바 등)
    });
});
// → qa-captures/signin@pixel7.json + .png`;

const DART = `// Dart: Appium이 준 page source와 스크린샷을 그대로 저장한다 (dart:io·dart:convert만 사용)
// get()은 Appium 서버에 GET 요청을 보내 응답의 'value'를 돌려주는 함수
final dir = Platform.environment['RUSTY_QA_CAPTURES'] ?? 'qa-captures';
Directory('raw').createSync();
File('raw/signin.xml').writeAsStringSync(await get('/session/$id/source'));
File('raw/signin.png').writeAsBytesSync(base64Decode(await get('/session/$id/screenshot')));
// 그다음 화면 기록으로 변환
await Process.run('npx', ['control-tower-rd', 'qa', 'app', 'raw/signin.xml', 'raw/signin.png',
    '--name', 'signin@pixel7', '--out', dir, '--mask-area', '0,0,1080,80'], runInShell: true);`;

const FLUTTER = `// Flutter: 요소 식별자는 Semantics(identifier:)로 붙인다 → Android resource-id
Semantics(identifier: 'signin', child: ElevatedButton(onPressed: signIn, child: const Text('Sign in')))`;

const GOLDEN = `// golden.mjs — 읽어 온 값으로 기준 문서를 만든다 (node golden.mjs)
import { writeFileSync } from 'node:fs';
import { createDocument, createNode, serializeDocument } from '@wonderwall1995/control-tower-rd/core';

const doc = createDocument();
const frame = doc.pages[0].frames[0];
Object.assign(frame, { name: 'signin', width: 1280, height: 800 });   // 캡처 이름에서 @크기를 뺀 것

const button = createNode('rectangle');
Object.assign(button, { frameId: frame.id, name: '로그인 버튼 @signin',   // @뒤 = data-testid
    x: 100, y: 200, width: 200, height: 40, fill: '#1d4ed8', radius: 8 });

const title = createNode('text');
Object.assign(title, { frameId: frame.id, name: '제목 @title',
    x: 100, y: 100, width: 320, height: 32, text: '로그인', fontSize: 24, fontWeight: 700, fill: '#111111' });

doc.pages[0].nodes.push(button, title);
writeFileSync('golden.rusty.json', serializeDocument(doc));`;

const PROMPT = `Figma MCP로 <프레임 링크>를 읽어(또는 <화면.xml>과 <화면.png>를 읽어) golden.mjs를 써 줘.
- 프레임 이름은 signin, 크기는 1280x800.
- 요소마다 위치·크기(정수 px), 색(#rrggbb), 글자·글자 크기·굵기, 모서리 반경만 옮긴다.
- 노드 이름 끝에 @<data-testid>를 붙인다. 모르는 값은 지어내지 말고 목록으로 알려 준다.`;

const COMPARE = `# 1) 기준 문서와 대조 (+ 이전 커밋의 화면과 비교)
git switch main && npx playwright test --grep @rusty
npx control-tower-rd qa save --captures qa-captures          # main 화면을 이전 화면으로 저장

git switch <작업 브랜치> && npx playwright test --grep @rusty
npx control-tower-rd qa compare --captures qa-captures --intent golden.rusty.json
# → qa-report/report.md, report.json, screens/

# 2) 기록 두 개만 바로 대조
npx control-tower-rd qa diff 이전.json PR.json --intent golden.rusty.json

# 3) 캡처를 편집기에서 열 문서로 바꾸기
npx control-tower-rd qa doc qa-captures/signin@1280x800.json   # 앱 화면은 색이 없어 주로 글자만 옮겨진다`;

export function Help({ onStart, onNext }: { onStart: () => void; onNext: () => void }) {
    return <article {...ui('rd.guide')} className="rd-guide" aria-label="Rusty-design Help"><div>
        <nav><button type="button" {...ui('rd.guide.start')} className="rd-primary" onClick={onStart}>새 프레임으로 디자인 시작</button><button type="button" {...ui('rd.guide.back')} onClick={onNext}>다음</button><HelpOptOut feature="rd"/></nav>
        <h1>Rusty-design 사용 안내</h1>
        <p>제품 저장소의 Playwright·Appium 테스트에서 화면을 기록하고, 이전 화면·기획 화면과 대조합니다. 제품 코드에는 아무것도 넣지 않습니다.</p>

        <h2>1. 패키지 이름</h2>
        <p><code>@wonderwall1995/control-tower-rd</code> 0.1.0. CLI 이름은 <code>control-tower-rd</code>입니다.</p>
        <p>GitHub Packages에는 아직 게시하지 않았습니다. 지금은 설치 파일(tgz)로 설치합니다.</p>
        <pre>{INSTALL}</pre>

        <h2>2. 호출 방법</h2>
        <table><tbody>
            <tr><th><code>…-rd/playwright</code></th><td><code>rustyCapture</code> — 테스트 중 화면 기록</td></tr>
            <tr><th><code>…-rd/appium</code></th><td><code>rustyCapture</code>·<code>appiumRecord</code> — 네이티브 앱 화면 기록</td></tr>
            <tr><th><code>…-rd</code></th><td><code>parseScreenRecord</code>·<code>compareRecords</code>·<code>renderMarkdownReport</code>·<code>lintScreen</code> 등 비교 엔진</td></tr>
            <tr><th><code>…-rd/core</code></th><td>디자인 문서(<code>.rusty.json</code>) 만들기·검사</td></tr>
            <tr><th><code>…-rd/png</code> · <code>/capture</code> · <code>/fidelity</code></th><td>PNG 입출력 · 브라우저 수집 함수 · 변환 충실도 검사</td></tr>
        </tbody></table>

        <h2>3. 기록할 화면 지정</h2>
        <h3>Playwright</h3>
        <pre>{CAPTURE}</pre>
        <ul>
            <li>화면은 <code>name</code>으로, 요소는 <code>data-testid</code>·<code>data-test</code>·<code>data-cy</code>·<code>data-design-id</code>(또는 <code>idAttributes</code>)로 짝을 짓습니다.</li>
            <li>결과를 HTML 리포트·Trace Viewer에 남기려면 <code>testInfo.attach</code>를 쓰고 <code>npx playwright test --trace on</code>으로 실행합니다. 예시는 <code>packages/rd/examples/</code>.</li>
        </ul>
        <h3>Appium (네이티브 앱) — Node</h3>
        <pre>{APPIUM}</pre>
        <ul>
            <li>Appium의 page source(XML)와 스크린샷으로 같은 형식의 기록을 만듭니다. 비교·리포트·QA 보기는 웹과 같습니다.</li>
            <li>요소 식별자: Android는 <code>resource-id</code> 끝 이름(없으면 <code>content-desc</code>), iOS는 <code>label</code>과 다른 <code>name</code>.</li>
            <li>XML에는 색·글꼴이 없습니다. 색 변화는 이전·PR 스크린샷의 픽셀 비교가 잡습니다.</li>
            <li>비밀번호 입력값은 기록하지 않습니다. <code>mask</code>한 영역은 스크린샷에서도 검게 칠합니다.</li>
            <li>Android 에뮬레이터에서 확인했습니다. iOS는 실기 확인 전입니다. 앱 안의 WebView 화면과 init 예제 생성은 지원하지 않습니다.</li>
        </ul>
        <h3>Appium — Dart와 그 밖의 언어</h3>
        <p>패키지는 JavaScript라서 Dart에서 import할 수 없습니다. 테스트는 XML과 PNG를 파일로 남기고 CLI <code>qa app</code>이 화면 기록으로 바꿉니다. 변환·비교하는 PC에는 Node 24 이상과 1번의 설치가 필요합니다(빈 폴더에 <code>package.json</code>을 두고 설치해도 됩니다).</p>
        <pre>{DART}</pre>
        <pre>{FLUTTER}</pre>
        <ul>
            <li>Flutter 3.35 + Android 에뮬레이터에서 확인했습니다. 화면 글자는 <code>content-desc</code>에서 읽습니다.</li>
            <li>같은 버전의 앱을 다시 깔 때는 capability <code>appium:enforceAppInstall: true</code>를 줍니다. 없으면 예전 앱을 찍을 수 있습니다.</li>
            <li>상태바(시계·배터리)는 <code>--mask-area x,y,w,h</code>로, 식별자는 <code>--mask a,b</code>로 가립니다. 원본 <code>raw/</code> 파일은 가려지지 않으니 커밋하지 않습니다.</li>
            <li><code>integration_test</code>와 <code>appium-flutter-driver</code>의 FLUTTER 컨텍스트는 지원하지 않습니다. NATIVE_APP 컨텍스트를 씁니다.</li>
        </ul>

        <h2>4. 기준(으뜸 예시) 세팅 — Figma 또는 XML + PNG</h2>
        <p>패키지가 Figma·XML·PNG를 직접 읽지는 않습니다. MCP를 연결한 에이전트가 값을 읽고 아래 형태의 스크립트로 <code>golden.rusty.json</code>을 만듭니다.</p>
        <pre>{PROMPT}</pre>
        <pre>{GOLDEN}</pre>
        <ul>
            <li>만든 파일은 왼쪽 위 “열기”로 열어 원본 PNG·Figma와 눈으로 확인합니다. 편집기는 JSON만 열 수 있습니다(PNG·XML 열기 없음).</li>
            <li>화면에서 직접 그린 뒤 “페이지 저장”(JSON)한 파일도 기준으로 쓸 수 있습니다.</li>
            <li>한 문서에 화면마다 프레임을 하나씩 두면 이름이 같은 캡처끼리 대조합니다.</li>
        </ul>

        <h2>5. 대조군 세팅과 대조</h2>
        <p>대조군은 Playwright 또는 Appium이 기록한 <code>qa-captures/</code>입니다. 아래 명령의 테스트 실행 부분만 쓰는 러너에 맞게 바꿉니다.</p>
        <pre>{COMPARE}</pre>
        <ul>
            <li>결과 분류: <strong>의도함</strong>(기준에 가까워진 변경) · <strong>잘못됨</strong>(기준과 맞던 것이 어긋남) · <strong>여전히 다름</strong> · <strong>미반영</strong> · <strong>기획 밖</strong>(기준 문서에 없는 요소).</li>
            <li>기준 문서와 대조하는 값: 글자, 위치·크기(±2px), 글자색·배경색, 글자 크기·굵기, 모서리 반경, 불투명도. 글꼴·그림자·테두리·이미지는 보지 않습니다. 앱 화면은 글자와 위치·크기만 대조합니다(프레임 크기: Android는 px, iOS는 pt).</li>
            <li>픽셀 비교는 캡처끼리(이전 ↔ PR)만 합니다. 기준 PNG와의 픽셀 비교는 없습니다.</li>
            <li>“QA (Code)” → “리포트 폴더”에서 <code>qa-report/</code>를 고르면 이전·PR 화면을 겹쳐 봅니다.</li>
        </ul>
    </div></article>;
}
