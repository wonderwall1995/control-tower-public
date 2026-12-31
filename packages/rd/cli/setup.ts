import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parseScreenRecord, type ScreenRecord } from '../compare/index.ts';
import { QA_CONFIG_FILE, readQaConfig } from './qaLocal.ts';

/**
 * 도입 안내: `control-tower-rd init`(설정·예제 생성)과 `control-tower-rd doctor`(환경·캡처 품질 진단).
 * 대상은 Playwright·Cypress로 테스트하는 TS·JS 프로젝트다. 기존 파일은 덮어쓰지 않고, 사용자 코드(support·config)는 고치지 않으며
 * 넣을 코드를 보여 준다. .gitignore만 빠진 줄을 덧붙인다.
 */

const run = promisify(execFile);
const PACKAGE = '@wonderwall1995/control-tower-rd';
const CAPTURE_PACKAGE = PACKAGE;
// Cypress 보류(REQ-0021, 사용자 지시: Playwright만 사용). 코드는 남기고 init·doctor에서 끈다. 되살릴 때 true + package.json exports·tsconfig exclude 복구.
const CYPRESS_ENABLED = false;
const IGNORE_LINES = ['.rusty/', 'qa-captures/', 'qa-report/'];

export interface Io {
    cwd: string;
    log: (message: string) => void;
    error: (message: string) => void;
}

export type Manager = 'pnpm' | 'yarn' | 'npm';

export interface ProjectInfo {
    root: string;
    name: string;
    manager: Manager;
    typescript: boolean;
    runners: { playwright?: string; cypress?: string; webdriverio?: string };
    scripts: Record<string, string>;
}

async function exists(path: string): Promise<boolean> {
    return stat(path).then(() => true, () => false);
}

async function readText(path: string): Promise<string | null> {
    return readFile(path, 'utf8').catch(() => null);
}

/** 현재 폴더의 package.json으로 프로젝트를 감지한다. */
export async function detectProject(cwd: string): Promise<ProjectInfo> {
    const root = resolve(cwd);
    const text = await readText(join(root, 'package.json'));
    if (text === null)
        throw new Error('package.json이 없습니다. 테스트할 프로젝트의 루트에서 실행하세요.');
    const pkg = JSON.parse(text) as { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const manager: Manager = (await exists(join(root, 'pnpm-lock.yaml'))) ? 'pnpm' : (await exists(join(root, 'yarn.lock'))) ? 'yarn' : 'npm';
    const runners: ProjectInfo['runners'] = {};
    if (deps['@playwright/test'])
        runners.playwright = deps['@playwright/test'];
    if (deps.cypress)
        runners.cypress = deps.cypress;
    if (deps.webdriverio || deps['@wdio/cli'])
        runners.webdriverio = deps.webdriverio ?? deps['@wdio/cli']!;
    return { root, name: pkg.name ?? '', manager, typescript: Boolean(deps.typescript) || (await exists(join(root, 'tsconfig.json'))), runners, scripts: pkg.scripts ?? {} };
}

function exec(manager: Manager, ...args: string[]): string[] {
    return manager === 'npm' ? ['npx', ...args] : manager === 'yarn' ? ['yarn', ...args] : ['pnpm', 'exec', ...args];
}

function install(manager: Manager): string[] {
    return manager === 'pnpm' ? ['pnpm', 'install', '--frozen-lockfile'] : manager === 'yarn' ? ['yarn', 'install', '--frozen-lockfile'] : ['npm', 'ci'];
}

export interface InitAction {
    path: string;
    kind: 'create' | 'append' | 'manual' | 'exists';
    reason: string;
    content: string;
}

// 캡처 SDK는 ESM이므로 JS 예제도 import를 쓴다(Playwright가 테스트 파일을 변환한다).
const PLAYWRIGHT_EXAMPLE = () => `import { test } from '@playwright/test';
import { rustyCapture } from '${CAPTURE_PACKAGE}/playwright';

// control-tower-rd 화면 기록 예제. '@rusty' 태그가 붙은 테스트만 rusty-qa.config.json의 캡처 명령이 실행한다.
// 화면마다 이름(화면 크기 포함)을 고정하고, 날짜·사용자명처럼 바뀌는 요소는 mask에 넣는다.
test('home @rusty', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await rustyCapture(page, { name: 'home@1440x900', outDir: process.env.RUSTY_QA_CAPTURES ?? 'qa-captures', mask: [] });
});
`;

const CYPRESS_EXAMPLE = `// control-tower-rd 화면 기록 예제. rusty-qa.config.json의 캡처 명령이 이 파일만 실행한다.
describe('control-tower-rd capture', () => {
    it('home', () => {
        cy.viewport(1440, 900);
        cy.visit('/');
        cy.rustyCapture('home@1440x900', { mask: [] });
    });
});
`;

const CYPRESS_SUPPORT = `import { addRustyCaptureCommand } from '${CAPTURE_PACKAGE}/cypress';\naddRustyCaptureCommand(Cypress.Commands, cy);\n`;
const CYPRESS_TYPES = `// cy.rustyCapture 타입(control-tower-rd init이 만듦)
declare namespace Cypress {
    interface Chainable {
        rustyCapture(name: string, options?: { mask?: string[]; step?: number; stabilityDelay?: number; idAttributes?: string[]; screenshot?: boolean }): Chainable<unknown>;
    }
}
`;
const CYPRESS_PLUGIN = `import { registerRustyCapture } from '${CAPTURE_PACKAGE}/cypress-plugin';
// cypress.config의 e2e.setupNodeEvents 안에서:
//     registerRustyCapture(on);
`;

async function firstExisting(root: string, candidates: string[]): Promise<string | null> {
    for (const candidate of candidates)
        if (await exists(join(root, candidate)))
            return candidate;
    return null;
}

/** init이 할 일을 계산한다(쓰지 않음). */
export async function planInit(project: ProjectInfo, runner: 'playwright' | 'cypress'): Promise<InitAction[]> {
    const { root, manager, typescript } = project;
    const actions: InitAction[] = [];
    const add = async (path: string, reason: string, content: string) => {
        actions.push({ path, kind: (await exists(join(root, path))) ? 'exists' : 'create', reason, content });
    };
    const ext = typescript ? 'ts' : 'js';
    const build = [install(manager), ...(project.scripts.build ? [[manager === 'npm' ? 'npm' : manager, 'run', 'build']] : [])];
    let capture: string[];
    if (runner === 'playwright') {
        const dir = (await firstExisting(root, ['tests/e2e', 'e2e', 'tests', 'test'])) ?? 'tests';
        const spec = dir + '/rusty-capture.spec.' + ext;
        await add(spec, 'Playwright 화면 기록 예제(@rusty 태그). playwright.config의 testDir 안에 있어야 실행된다', PLAYWRIGHT_EXAMPLE());
        capture = exec(manager, 'playwright', 'test', '--grep', '@rusty');
    }
    else {
        const spec = 'cypress/e2e/rusty-capture.cy.' + ext;
        await add(spec, 'Cypress 화면 기록 예제', CYPRESS_EXAMPLE);
        capture = exec(manager, 'cypress', 'run', '--spec', spec);
        const support = await firstExisting(root, ['cypress/support/e2e.ts', 'cypress/support/e2e.js', 'cypress/support/e2e.mjs']);
        if (!support)
            await add('cypress/support/e2e.' + ext, 'Cypress support 파일(명령 등록)', CYPRESS_SUPPORT);
        else if (!((await readText(join(root, support))) ?? '').includes('addRustyCaptureCommand'))
            actions.push({ path: support, kind: 'manual', reason: 'support 파일에 명령 등록 두 줄을 추가하세요(자동으로 고치지 않음)', content: CYPRESS_SUPPORT });
        if (typescript)
            await add('cypress/support/rusty-capture.d.ts', 'cy.rustyCapture 타입 선언', CYPRESS_TYPES);
        const config = await firstExisting(root, ['cypress.config.ts', 'cypress.config.js', 'cypress.config.mjs', 'cypress.config.cjs']);
        if (!config || !((await readText(join(root, config))) ?? '').includes('registerRustyCapture'))
            actions.push({ path: config ?? 'cypress.config.' + ext, kind: 'manual', reason: '기록 저장·스크린샷 이동 플러그인을 setupNodeEvents에 등록하세요(자동으로 고치지 않음)', content: CYPRESS_PLUGIN });
    }
    await add(QA_CONFIG_FILE, '과거 커밋 기준 화면·qa capture용 빌드·캡처 명령(필요하면 고쳐 쓴다)', JSON.stringify({
        schema: 'rusty-design/qa-config', version: 1, store: '.rusty/baselines', worktrees: '.rusty/worktrees', captures: '.rusty/captures', build, capture, timeoutSeconds: 900,
    }, null, 2) + '\n');
    const ignore = (await readText(join(root, '.gitignore'))) ?? '';
    const lines = ignore.split(/\r?\n/).map(line => line.trim());
    const missing = IGNORE_LINES.filter(line => !lines.includes(line) && !lines.includes(line.slice(0, -1)));
    if (missing.length > 0)
        actions.push({ path: '.gitignore', kind: 'append', reason: '기준 화면·작업 폴더·캡처·리포트를 Git에서 제외', content: (ignore && !ignore.endsWith('\n') ? '\n' : '') + '# control-tower-rd\n' + missing.join('\n') + '\n' });
    return actions;
}

export async function applyInit(root: string, actions: InitAction[]): Promise<void> {
    for (const action of actions) {
        const path = join(root, action.path);
        if (action.kind === 'create') {
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, action.content, { encoding: 'utf8', flag: 'wx' }); // 그 사이 생긴 파일도 덮어쓰지 않는다
        }
        else if (action.kind === 'append')
            await appendFile(path, action.content, 'utf8');
    }
}

const LABEL: Record<InitAction['kind'], string> = { create: '만듦', append: '덧붙임', manual: '직접 추가', exists: '이미 있음(그대로 둠)' };

export async function runInit(args: string[], io: Io): Promise<number> {
    const dryRun = args.includes('--dry-run');
    const runnerAt = args.indexOf('--runner');
    const wanted = runnerAt >= 0 ? args[runnerAt + 1] : undefined;
    // Without --runner (runnerAt -1) every argument is checked; the original skipped index 0 here (REQ-0021 review).
    const unknown = args.filter((arg, index) => arg !== '--dry-run' && (runnerAt < 0 || (index !== runnerAt && index !== runnerAt + 1)));
    if (unknown.length > 0 || (runnerAt >= 0 && wanted !== 'playwright' && !(CYPRESS_ENABLED && wanted === 'cypress')))
        throw new Error('사용법: control-tower-rd init [--runner playwright] [--dry-run]');
    const project = await detectProject(io.cwd);
    const runner = (wanted as 'playwright' | 'cypress' | undefined) ?? (project.runners.playwright ? 'playwright' : CYPRESS_ENABLED && project.runners.cypress ? 'cypress' : undefined);
    if (!runner)
        throw new Error('Playwright(@playwright/test)를 찾지 못했습니다. 테스트 러너를 먼저 설치하거나 --runner로 지정하세요.');
    const actions = await planInit(project, runner);
    io.log('control-tower-rd init: ' + (project.name || project.root) + ' · ' + runner + ' · ' + project.manager + (project.typescript ? ' · TypeScript' : '') + (dryRun ? ' (미리 보기)' : ''));
    for (const action of actions) {
        io.log('- [' + LABEL[action.kind] + '] ' + action.path + ' — ' + action.reason);
        if (action.kind === 'manual' || (dryRun && action.kind !== 'exists'))
            io.log(action.content.split('\n').map(line => '    ' + line).join('\n'));
    }
    if (!dryRun)
        await applyInit(project.root, actions);
    io.log('다음: 설치 확인은 control-tower-rd doctor, 기록은 테스트 실행(또는 control-tower-rd qa capture), 비교는 control-tower-rd qa run --captures qa-captures');
    return 0;
}

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip';

export interface Check {
    name: string;
    status: CheckStatus;
    detail: string;
    hint?: string;
}

/**
 * 설치된 패키지 버전. exports로 package.json을 막은 패키지(우리 패키지 포함)도 읽도록 require.resolve 대신
 * 프로젝트에서 위로 node_modules/<이름>/package.json을 찾는다.
 */
export function installedVersion(root: string, name: string): string | null {
    let dir = resolve(root);
    for (;;) {
        try {
            return (JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version;
        }
        catch {
            const parent = dirname(dir);
            if (parent === dir)
                return null;
            dir = parent;
        }
    }
}

function satisfiesNode(range: string | undefined, version: string): boolean {
    const minimum = /(\d+)/.exec(range ?? '')?.[1];
    return !minimum || Number(version.split('.')[0]) >= Number(minimum);
}

async function git(cwd: string, args: string[]): Promise<string | null> {
    return run('git', args, { cwd, windowsHide: true }).then(result => result.stdout.trim(), () => null);
}

async function readCaptureFolder(dir: string): Promise<ScreenRecord[]> {
    let names: string[];
    try {
        names = await readdir(dir);
    }
    catch {
        return [];
    }
    const records: ScreenRecord[] = [];
    for (const name of names.filter(item => item.endsWith('.json')).sort()) {
        try {
            records.push(parseScreenRecord(JSON.parse(await readFile(join(dir, name), 'utf8'))));
        }
        catch {
            // 화면 구조 기록이 아닌 JSON은 건너뛴다
        }
    }
    return records;
}

const INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'slider', 'combobox', 'textbox', 'searchbox']);

/** 캡처 기록으로 짝 품질을 진단한다: 식별자 비율, 이름 없는 아이콘 조작 요소, 랜드마크, 화면 크기 */
export function captureQuality(records: ScreenRecord[]): Check[] {
    const checks: Check[] = [];
    let interactive = 0, identified = 0, nameless = 0, withLandmark = 0;
    const viewports = new Set<string>();
    const landmarks = new Set(['banner', 'navigation', 'main', 'complementary', 'contentinfo']);
    for (const record of records) {
        viewports.add(record.environment.viewport.width + 'x' + record.environment.viewport.height + '@' + record.environment.devicePixelRatio);
        if (record.elements.some(element => landmarks.has(element.role)))
            withLandmark++;
        for (const element of record.elements) {
            // 조작 요소는 역할로 센다(식별자가 붙은 레이아웃 컨테이너도 control로 기록되므로 kind로 세지 않는다).
            if (!INTERACTIVE_ROLES.has(element.role))
                continue;
            interactive++;
            if (element.testId)
                identified++;
            if (!element.text && !element.name)
                nameless++;
        }
    }
    const ratio = interactive === 0 ? 1 : identified / interactive;
    checks.push({ name: '식별자 비율(조작 요소)', status: ratio >= 0.5 ? 'ok' : 'warn', detail: identified + '/' + interactive + ' (' + Math.round(ratio * 100) + '%)', ...(ratio < 0.5 ? { hint: '버튼·입력 등 핵심 요소에 data-testid(또는 idAttributes로 지정한 속성)를 붙이면 짝이 안정된다' } : {}) });
    checks.push({ name: '이름 없는 아이콘 조작 요소', status: nameless === 0 ? 'ok' : 'warn', detail: nameless + '개', ...(nameless ? { hint: 'aria-label·title을 붙이면 리포트에서 읽을 수 있고 짝 단서가 된다' } : {}) });
    // 네이티브 앱(Appium) 화면에는 랜드마크가 없다.
    const web = records.filter(record => !record.environment.userAgent.startsWith('appium ')).length;
    if (web) checks.push({ name: '랜드마크(header·nav·main·aside)', status: withLandmark >= web ? 'ok' : 'warn', detail: withLandmark + '/' + web + '개 화면', ...(withLandmark < web ? { hint: '랜드마크가 있으면 리포트가 영역별로 묶인다' } : {}) });
    checks.push({ name: '화면 크기·배율', status: viewports.size <= 1 ? 'ok' : 'warn', detail: [...viewports].join(', ') || '-', ...(viewports.size > 1 ? { hint: '화면마다 크기가 달라도 되지만, 같은 이름의 화면은 기준과 PR에서 같아야 한다' } : {}) });
    return checks;
}

export async function runDoctor(args: string[], io: Io): Promise<number> {
    const json = args.includes('--json');
    const capturesAt = args.indexOf('--captures');
    const captures = resolve(io.cwd, capturesAt >= 0 ? args[capturesAt + 1] ?? '' : 'qa-captures');
    const checks: Check[] = [];
    const push = (check: Check) => checks.push(check);

    // Self-reference by name: the same line works from source (cli/) and from the published build (dist/cli/).
    const own = createRequire(import.meta.url)(PACKAGE + '/package.json') as { version: string; engines?: { node?: string } };
    push({ name: 'Node.js', status: satisfiesNode(own.engines?.node, process.versions.node) ? 'ok' : 'fail', detail: process.versions.node + ' (요구 ' + (own.engines?.node ?? '-') + ')', hint: 'Node.js를 요구 버전 이상으로 올리세요' });
    let project: ProjectInfo | null = null;
    try {
        project = await detectProject(io.cwd);
        push({ name: 'package.json', status: 'ok', detail: (project.name || '(이름 없음)') + ' · ' + project.manager + (project.typescript ? ' · TypeScript' : '') });
    }
    catch (error) {
        push({ name: 'package.json', status: 'fail', detail: error instanceof Error ? error.message : String(error) });
    }
    if (project) {
        const runners = Object.entries(project.runners).filter(([name]) => CYPRESS_ENABLED || name !== 'cypress').map(([name, version]) => name + ' ' + version);
        push({ name: '테스트 러너', status: runners.length ? 'ok' : 'fail', detail: runners.join(', ') || '없음', hint: 'Playwright(@playwright/test) 또는 Appium용 WebdriverIO를 설치하세요' });
        const root = project.root;
        const version = (name: string) => installedVersion(root, name);
        const capture = version(CAPTURE_PACKAGE);
        push({ name: '캡처 SDK', status: capture ? 'ok' : 'fail', detail: capture ? CAPTURE_PACKAGE + ' ' + capture : '설치되지 않음', hint: '개발 의존성으로 ' + CAPTURE_PACKAGE + '를 설치하세요(README 설치 방법)' });
        const pngjs = version('pngjs');
        push({ name: 'pngjs(픽셀 비교)', status: pngjs ? 'ok' : 'fail', detail: pngjs ?? '설치되지 않음', hint: 'npm 7+·pnpm은 자동 설치한다. 아니면 pngjs@7.0.0을 추가하세요' });
        if (CYPRESS_ENABLED && project.runners.cypress) { // Cypress 보류(REQ-0021)
            const support = await firstExisting(project.root, ['cypress/support/e2e.ts', 'cypress/support/e2e.js', 'cypress/support/e2e.mjs']);
            const config = await firstExisting(project.root, ['cypress.config.ts', 'cypress.config.js', 'cypress.config.mjs', 'cypress.config.cjs']);
            const supportOk = support !== null && ((await readText(join(project.root, support))) ?? '').includes('addRustyCaptureCommand');
            const configOk = config !== null && ((await readText(join(project.root, config))) ?? '').includes('registerRustyCapture');
            push({ name: 'Cypress 명령 등록', status: supportOk ? 'ok' : 'fail', detail: support ?? 'support 파일 없음', hint: 'control-tower-rd init --runner cypress가 넣을 코드를 보여 준다' });
            push({ name: 'Cypress 플러그인 등록', status: configOk ? 'ok' : 'fail', detail: config ?? 'cypress.config 없음', hint: 'setupNodeEvents에서 registerRustyCapture(on)' });
        }
    }
    try {
        await readQaConfig(project?.root ?? io.cwd);
        push({ name: QA_CONFIG_FILE, status: 'ok', detail: '유효' });
    }
    catch (error) {
        const missing = !(await exists(join(project?.root ?? io.cwd, QA_CONFIG_FILE)));
        push({ name: QA_CONFIG_FILE, status: missing ? 'warn' : 'fail', detail: missing ? '없음(qa capture·baseline --at에만 필요)' : (error instanceof Error ? error.message : String(error)), hint: 'control-tower-rd init이 만든다' });
    }
    const ignore = ((await readText(join(project?.root ?? io.cwd, '.gitignore'))) ?? '').split(/\r?\n/).map(line => line.trim());
    const notIgnored = IGNORE_LINES.filter(line => !ignore.includes(line) && !ignore.includes(line.slice(0, -1)));
    push({ name: '.gitignore', status: notIgnored.length ? 'warn' : 'ok', detail: notIgnored.length ? '빠짐: ' + notIgnored.join(' ') : '기준 화면·캡처·리포트 제외됨', hint: 'control-tower-rd init이 덧붙인다' });
    const root = project?.root ?? io.cwd;
    const inside = await git(root, ['rev-parse', '--is-inside-work-tree']);
    if (inside !== 'true')
        push({ name: 'Git', status: 'warn', detail: 'Git 저장소가 아님', hint: '기준 화면은 커밋별로 저장하고 merge-base로 비교하므로 Git이 필요하다' });
    else {
        const base = (await git(root, ['merge-base', 'HEAD', 'main'])) ?? (await git(root, ['merge-base', 'HEAD', 'origin/main']));
        push({ name: 'Git 기준 브랜치', status: base ? 'ok' : 'warn', detail: base ? 'main과 merge-base ' + base.slice(0, 12) : 'main을 찾지 못함', hint: '기준 브랜치가 main이 아니면 qa 명령에 --base-branch를 준다' });
        if (base) {
            const store = join(root, '.rusty', 'baselines', base);
            push({ name: '기준 화면', status: (await exists(store)) ? 'ok' : 'warn', detail: (await exists(store)) ? relative(root, store) : 'merge-base 커밋의 기준 화면 없음', hint: 'main에서 테스트 후 control-tower-rd qa save, 또는 control-tower-rd qa baseline --at main' });
        }
    }
    const records = await readCaptureFolder(captures);
    if (records.length === 0)
        push({ name: '캡처 품질', status: 'skip', detail: relative(io.cwd, captures) + '에 화면 구조 기록 없음', hint: '테스트를 한 번 돌린 뒤 다시 진단하면 식별자·이름·랜드마크를 본다' });
    else
        checks.push(...captureQuality(records).map(check => ({ ...check, name: check.name + ' · ' + records.length + '개 화면' })));

    if (json)
        io.log(JSON.stringify(checks, null, 1));
    else {
        const mark: Record<CheckStatus, string> = { ok: '✓', warn: '!', fail: '✗', skip: '-' };
        io.log('control-tower-rd doctor (' + own.version + ')');
        for (const check of checks)
            io.log(mark[check.status] + ' ' + check.name + ': ' + check.detail + (check.status === 'warn' || check.status === 'fail' ? (check.hint ? '\n    → ' + check.hint : '') : ''));
        const fails = checks.filter(check => check.status === 'fail').length;
        const warns = checks.filter(check => check.status === 'warn').length;
        io.log(fails ? '실패 ' + fails + ' · 경고 ' + warns : '실패 없음 · 경고 ' + warns);
    }
    return checks.some(check => check.status === 'fail') ? 1 : 0;
}
