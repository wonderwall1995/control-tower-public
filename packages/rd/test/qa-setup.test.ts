import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { captureQuality, detectProject, planInit, runDoctor, runInit } from '../cli/setup.ts';
import { element, record } from './qa-helpers.ts';

async function project(files: Record<string, string>): Promise<string> {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'rusty-setup-')));
    for (const [path, content] of Object.entries(files)) {
        await mkdir(join(root, path, '..'), { recursive: true });
        await writeFile(join(root, path), content);
    }
    return root;
}

const io = (cwd: string) => { const logs: string[] = []; return { logs, io: { cwd, log: (m: string) => logs.push(m), error: (m: string) => logs.push('ERR ' + m) } }; };

void test('init detects a Playwright TypeScript project and creates config, example and ignore lines without overwriting', async () => {
    const root = await project({
        'package.json': JSON.stringify({ name: 'shop', scripts: { build: 'vite build' }, devDependencies: { '@playwright/test': '1.50.0', typescript: '5.0.0' } }),
        'pnpm-lock.yaml': '',
        'tests/home.spec.ts': '',
        '.gitignore': 'node_modules\nqa-report/',
    });
    try {
        const info = await detectProject(root);
        assert.deepEqual([info.manager, info.typescript, info.runners], ['pnpm', true, { playwright: '1.50.0' }]);
        const { logs, io: setupIo } = io(root);
        assert.equal(await runInit(['--dry-run'], setupIo), 0);
        assert.match(logs.join('\n'), /\[만듦\] tests\/rusty-capture\.spec\.ts/);
        await assert.rejects(readFile(join(root, 'rusty-qa.config.json')));
        assert.equal(await runInit([], setupIo), 0);
        const config = JSON.parse(await readFile(join(root, 'rusty-qa.config.json'), 'utf8')) as { build: string[][]; capture: string[] };
        assert.deepEqual(config.build, [['pnpm', 'install', '--frozen-lockfile'], ['pnpm', 'run', 'build']]);
        assert.deepEqual(config.capture, ['pnpm', 'exec', 'playwright', 'test', '--grep', '@rusty']);
        assert.match(await readFile(join(root, 'tests', 'rusty-capture.spec.ts'), 'utf8'), /rustyCapture\(page, \{ name: 'home@1440x900'/);
        assert.equal(await readFile(join(root, '.gitignore'), 'utf8'), 'node_modules\nqa-report/\n# control-tower-rd\n.rusty/\nqa-captures/\n');
        // 두 번째 실행은 아무것도 덮어쓰지 않는다
        await writeFile(join(root, 'tests', 'rusty-capture.spec.ts'), '// 내가 고친 예제');
        logs.length = 0;
        assert.equal(await runInit([], setupIo), 0);
        assert.match(logs.join('\n'), /\[이미 있음\(그대로 둠\)\] tests\/rusty-capture\.spec\.ts/);
        assert.equal(await readFile(join(root, 'tests', 'rusty-capture.spec.ts'), 'utf8'), '// 내가 고친 예제');
        assert.ok(!logs.join('\n').includes('[덧붙임] .gitignore'));
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

void test('Cypress is on hold: init rejects --runner cypress and ignores a Cypress-only project (REQ-0021)', async () => {
    const root = await project({ 'package.json': JSON.stringify({ devDependencies: { cypress: '13.0.0' } }) });
    try {
        await assert.rejects(runInit(['--runner', 'cypress'], io(root).io), /사용법/);
        await assert.rejects(runInit([], io(root).io), /Playwright\(@playwright\/test\)를 찾지 못했습니다/);
        await mkdir(join(root, 'node_modules/@wonderwall1995/control-tower-rd'), { recursive: true });
        await writeFile(join(root, 'node_modules/@wonderwall1995/control-tower-rd/package.json'), JSON.stringify({ name: '@wonderwall1995/control-tower-rd', version: '0.1.0' }));
        await mkdir(join(root, 'node_modules/pngjs'), { recursive: true });
        await writeFile(join(root, 'node_modules/pngjs/package.json'), JSON.stringify({ name: 'pngjs', version: '7.0.0' }));
        const doctor = io(root);
        assert.equal(await runDoctor([], doctor.io), 1); // a Cypress-only project has no usable runner
        assert.match(doctor.logs.join('\n'), /✗ 테스트 러너: 없음/);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

void test('init checks every argument when --runner is absent (REQ-0021 review)', async () => {
    const root = await project({ 'package.json': JSON.stringify({ devDependencies: { '@playwright/test': '1.50.0' } }) });
    try {
        await assert.rejects(runInit(['--dryrun'], io(root).io), /사용법/);
        await assert.rejects(runInit(['--dry-run', 'extra'], io(root).io), /사용법/);
        assert.equal(await runInit(['--dry-run'], io(root).io), 0);
        await assert.rejects(readFile(join(root, 'rusty-qa.config.json'))); // dry run writes nothing
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

void test('init for Cypress creates the example and types but only shows the lines for existing support and config files', { skip: 'Cypress 보류(REQ-0021)' }, async () => {
    const root = await project({
        'package.json': JSON.stringify({ devDependencies: { cypress: '13.0.0' } }),
        'cypress/support/e2e.js': "import './commands';\n",
        'cypress.config.js': 'module.exports = {};\n',
    });
    try {
        const actions = await planInit(await detectProject(root), 'cypress');
        assert.deepEqual(actions.map(a => [a.path, a.kind]), [
            ['cypress/e2e/rusty-capture.cy.js', 'create'],
            ['cypress/support/e2e.js', 'manual'],
            ['cypress.config.js', 'manual'],
            ['rusty-qa.config.json', 'create'],
            ['.gitignore', 'append'],
        ]);
        assert.match(actions[1]!.content, /addRustyCaptureCommand\(Cypress\.Commands, cy\)/);
        assert.deepEqual((JSON.parse(actions[3]!.content) as { capture: string[] }).capture, ['npx', 'cypress', 'run', '--spec', 'cypress/e2e/rusty-capture.cy.js']);
        const { io: setupIo } = io(root);
        await runInit([], setupIo);
        assert.equal(await readFile(join(root, 'cypress/support/e2e.js'), 'utf8'), "import './commands';\n"); // 사용자 코드는 그대로
        await assert.rejects(runInit(['--runner', 'jest'], setupIo), /사용법/);
        const empty = await project({ 'package.json': '{}' });
        await assert.rejects(runInit([], io(empty).io), /Playwright.*Cypress.*찾지 못했습니다/);
        await rm(empty, { recursive: true, force: true });
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

void test('doctor fails without the SDK, passes when installed, and reports capture quality', async () => {
    const root = await project({
        'package.json': JSON.stringify({ name: 'shop', devDependencies: { '@playwright/test': '1.50.0' } }),
        '.gitignore': '.rusty/\nqa-captures/\nqa-report/\n',
    });
    try {
        const first = io(root);
        assert.equal(await runDoctor([], first.io), 1);
        assert.match(first.logs.join('\n'), /✗ 캡처 SDK: 설치되지 않음/);
        assert.match(first.logs.join('\n'), /! Git: Git 저장소가 아님/);
        assert.match(first.logs.join('\n'), /- 캡처 품질: qa-captures에 화면 구조 기록 없음/);

        await mkdir(join(root, 'node_modules/@wonderwall1995/control-tower-rd'), { recursive: true });
        await writeFile(join(root, 'node_modules/@wonderwall1995/control-tower-rd/package.json'), JSON.stringify({ name: '@wonderwall1995/control-tower-rd', version: '0.1.0', exports: { '.': './dist/index.js' } })); // exports가 package.json을 막는 실제 패키지와 같게
        await mkdir(join(root, 'node_modules/pngjs'), { recursive: true });
        await writeFile(join(root, 'node_modules/pngjs/package.json'), JSON.stringify({ name: 'pngjs', version: '7.0.0' }));
        await mkdir(join(root, 'qa-captures'));
        await writeFile(join(root, 'qa-captures', 'home.json'), JSON.stringify(record('home', [element(0, { role: 'banner', tag: 'header' }), element(1, { role: 'button', tag: 'button', kind: 'control', text: '', testId: 'buy' }), element(2, { role: 'button', tag: 'button', kind: 'control', text: '' })])));
        const second = io(root);
        assert.equal(await runDoctor(['--json'], second.io), 0);
        const checks = JSON.parse(second.logs[0]!) as { name: string; status: string; detail: string }[];
        const byName = (prefix: string) => checks.find(c => c.name.startsWith(prefix))!;
        assert.deepEqual([byName('캡처 SDK').status, byName('pngjs').status], ['ok', 'ok']);
        assert.deepEqual([byName('식별자 비율').status, byName('식별자 비율').detail], ['ok', '1/2 (50%)']);
        assert.deepEqual([byName('이름 없는').status, byName('이름 없는').detail], ['warn', '2개']);
        assert.equal(byName('rusty-qa.config.json').status, 'warn');
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

void test('capture quality warns on low identifier coverage, missing landmarks and mixed viewports', () => {
    const checks = captureQuality([
        record('a', [element(0, { role: 'link', tag: 'a', text: '홈' }), element(1, { role: 'link', tag: 'a', text: '상품' })]),
        record('b', [element(0, { role: 'banner', tag: 'header' })], { width: 390, height: 844 }),
    ]);
    assert.deepEqual(checks.map(c => [c.name, c.status]), [['식별자 비율(조작 요소)', 'warn'], ['이름 없는 아이콘 조작 요소', 'ok'], ['랜드마크(header·nav·main·aside)', 'warn'], ['화면 크기·배율', 'warn']]);
});
