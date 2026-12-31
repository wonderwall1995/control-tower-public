/**
 * 빈 프로젝트 설치 검증(수동, 네트워크 필요). 배포할 패키지를 묶어 새 프로젝트에 npm으로 설치하고(overrides 없음),
 * control-tower-rd init → doctor → qa capture → qa save → 화면 변경 → qa compare까지 실제로 돌린다.
 * 사용: pnpm rd:check [-- --keep] (rusty-design scripts/smoke-install.ts를 단일 패키지 control-tower-rd로 옮김, REQ-0021)
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const keep = process.argv.includes('--keep');
const SAFE = /^[\w.:/\\@+=,%-]+$/;

function sh(cwd: string, command: string[], allowFail = false): { code: number; out: string } {
    if (process.platform === 'win32' && command.some(arg => !SAFE.test(arg)))
        throw new Error('안전하지 않은 인자: ' + command.join(' '));
    const file: string = process.platform === 'win32' ? 'cmd.exe' : command[0]!;
    const args: string[] = process.platform === 'win32' ? ['/d', '/s', '/c', command.join(' ')] : command.slice(1);
    const result = spawnSync(file, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: process.platform === 'win32', env: { ...process.env, CI: '1' } });
    const code = result.status ?? 1;
    const out = (result.stdout ?? '') + (result.stderr ?? '');
    if (code !== 0 && !allowFail)
        throw new Error(command.join(' ') + ' 실패(' + code + ')\n' + out);
    return { code, out };
}

function step(name: string) {
    console.log('\n== ' + name);
}

const artifacts = join(repo, '.local', 'rd');
// Only this package's earlier tarballs are removed, so the check installs exactly the one it just packed (REQ-0021 review).
for (const name of existsSync(artifacts) ? readdirSync(artifacts) : [])
    if (/^wonderwall1995-control-tower-rd-.*\.tgz$/.test(name))
        rmSync(join(artifacts, name));
step('패키지 빌드·묶기');
sh(repo, ['pnpm', 'rd:pack']);
const tarballs = readdirSync(artifacts).filter(name => /^wonderwall1995-control-tower-rd-.*\.tgz$/.test(name)).map(name => join(artifacts, name));
console.log(tarballs.map(path => path.split(/[\\/]/).pop()).join('\n'));

const project = mkdtempSync(join(tmpdir(), 'ct-rd-smoke-'));
console.log('프로젝트: ' + project);
try {
    step('빈 프로젝트와 앱');
    const page = (color: string) => `<!doctype html><html><body style="margin:0;font:16px Arial"><header style="height:48px;background:#111827"></header><main><button data-testid="buy" style="background:${color};color:#fff;border:0;padding:10px 20px;margin:24px">구매</button></main></body></html>`;
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'smoke-shop', private: true, type: 'module' }, null, 2));
    writeFileSync(join(project, 'index.html'), page('#2563eb'));
    // /signin·/main·/settings are the example app pages (packages/rd/examples/app); everything else is index.html.
    writeFileSync(join(project, 'serve.mjs'), "import { createServer } from 'node:http';\nimport { readFileSync } from 'node:fs';\nconst pages = ['/signin', '/main', '/settings'];\ncreateServer((req, res) => { const path = (req.url ?? '/').split('?')[0]; res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(readFileSync(pages.includes(path) ? 'app' + path + '.html' : 'index.html')); }).listen(4451, '127.0.0.1');\n");
    writeFileSync(join(project, 'playwright.config.js'), "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', use: { baseURL: 'http://127.0.0.1:4451', channel: 'msedge' }, webServer: { command: 'node serve.mjs', url: 'http://127.0.0.1:4451', reuseExistingServer: false } });\n");
    mkdirSync(join(project, 'tests'));
    writeFileSync(join(project, '.gitignore'), 'node_modules/\n');

    step('설치(npm, overrides 없음)');
    const playwright = '1.65.2'; // rusty-design's tested version; control-tower itself has no Playwright.
    sh(project, ['npm', 'install', '--no-audit', '--no-fund', '-D', ...tarballs, '@playwright/test@' + playwright]);
    const installed = JSON.parse(readFileSync(join(project, 'node_modules/@wonderwall1995/control-tower-rd/package.json'), 'utf8')) as { exports: Record<string, unknown>; bin: Record<string, string> };
    console.log('설치된 exports: ' + Object.keys(installed.exports).join(' ') + ' · bin ' + JSON.stringify(installed.bin));

    step('git과 init');
    sh(project, ['git', 'init', '-b', 'main']);
    sh(project, ['git', 'config', 'user.email', 'smoke@example.invalid']);
    sh(project, ['git', 'config', 'user.name', 'smoke']);
    console.log(sh(project, ['npx', 'control-tower-rd', 'init']).out);
    sh(project, ['git', 'add', '.']);
    sh(project, ['git', 'commit', '-m', 'base']);

    step('doctor(캡처 전)');
    const before = sh(project, ['npx', 'control-tower-rd', 'doctor'], true);
    console.log(before.out + '종료 ' + before.code);
    if (before.code !== 0)
        throw new Error('doctor가 실패를 보고했습니다.');

    step('main: 캡처와 기준 화면 저장');
    console.log(sh(project, ['npx', 'control-tower-rd', 'qa', 'capture']).out.split('\n').slice(-3).join('\n'));
    console.log(sh(project, ['npx', 'control-tower-rd', 'qa', 'save', '--captures', 'qa-captures']).out);

    step('PR: 버튼 색 변경 후 비교');
    sh(project, ['git', 'checkout', '-b', 'feature']);
    writeFileSync(join(project, 'index.html'), page('#16a34a'));
    sh(project, ['git', 'commit', '-am', 'green']);
    sh(project, ['npx', 'control-tower-rd', 'qa', 'capture']);
    const compare = sh(project, ['npx', 'control-tower-rd', 'qa', 'compare', '--captures', 'qa-captures', '--fail-on-change', '--lint'], true);
    console.log(compare.out + '종료 ' + compare.code);
    const report = readFileSync(join(project, 'qa-report', 'report.md'), 'utf8');
    if (compare.code !== 1 || !/\[data-testid=buy\][^\n]*backgroundColor/.test(report))
        throw new Error('버튼 색 변경을 찾지 못했습니다.\n' + report);

    step('예시 셋(signin·main·settings): 두 번 실행, 두 번째는 main 기준 비교');
    const examples = join(repo, 'packages', 'rd', 'examples');
    cpSync(join(examples, 'app'), join(project, 'app'), { recursive: true });
    mkdirSync(join(project, 'tests', 'examples'));
    for (const name of ['signin', 'main', 'settings'])
        cpSync(join(examples, name + '.spec.ts'), join(project, 'tests', 'examples', name + '.spec.ts'));
    for (const round of [1, 2]) {
        const run = sh(project, ['npx', 'playwright', 'test', 'tests/examples', '--trace', 'on', '--reporter=json'], true);
        type Spec = { title: string; tests: { results: { attachments: { name: string }[] }[] }[] };
        const report = JSON.parse(run.out.slice(run.out.indexOf('{'))) as { stats: { expected: number; unexpected: number }; suites: { specs: Spec[] }[] };
        const attached = report.suites.flatMap(suite => suite.specs).map(spec => spec.title + ': ' + spec.tests.flatMap(t => t.results.flatMap(r => r.attachments.map(a => a.name))).join(', '));
        console.log(round + '회차: 통과 ' + report.stats.expected + ' · 실패 ' + report.stats.unexpected + '\n  ' + attached.join('\n  '));
        if (report.stats.unexpected !== 0 || report.stats.expected !== 3)
            throw new Error('예시 실패\n' + run.out.slice(-4000));
        if (round === 2 && !attached.some(line => line.startsWith('main') && line.includes('rd-compare-main.md')))
            throw new Error('두 번째 실행에서 main 기준 비교 첨부가 없습니다.');
    }

    step('doctor(캡처 후)');
    const after = sh(project, ['npx', 'control-tower-rd', 'doctor'], true);
    console.log(after.out + '종료 ' + after.code);
    if (after.code !== 0)
        throw new Error('캡처 후 doctor가 실패를 보고했습니다.');
    console.log('\n빈 프로젝트 설치 검증 통과');
}
finally {
    if (!keep)
        rmSync(project, { recursive: true, force: true });
}
