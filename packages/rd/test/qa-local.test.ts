import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runQa } from '../cli/qa.ts';
import { element, record } from './qa-helpers.ts';

function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const exists = (path: string) => stat(path).then(() => true, () => false);

const BUILD = `import { writeFileSync } from 'node:fs';
writeFileSync('built.txt', 'ok');
`;
// 현재 저장소의 캡처 명령: 대상 빌드 폴더의 screen.json을 화면 구조 기록으로 저장한다.
const CAPTURE = `import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const target = process.env.RUSTY_QA_TARGET, out = process.env.RUSTY_QA_CAPTURES;
if (!existsSync(join(target, 'built.txt')) && !existsSync(join(target, 'screen.json'))) process.exit(3);
copyFileSync(join(target, 'screen.json'), join(out, 'home.json'));
`;

void test('qa baseline builds a past commit in a local worktree, and worktrees can be listed, removed and restored', async () => {
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'rusty-qa-local-')));
    const logs: string[] = [];
    const io = { cwd: repo, log: (m: string) => logs.push(m), error: (m: string) => logs.push('ERR ' + m) };
    const screen = (text: string) => JSON.stringify(record('home', [element(0, { testId: 'cta', kind: 'text', text })]));
    try {
        git(repo, 'init', '-b', 'main');
        git(repo, 'config', 'user.email', 'qa@example.invalid');
        git(repo, 'config', 'user.name', 'qa');
        await writeFile(join(repo, '.gitignore'), '.rusty/\nqa-captures/\nqa-report/\nbuilt.txt\n');
        await writeFile(join(repo, 'rusty-qa.config.json'), JSON.stringify({ schema: 'rusty-design/qa-config', version: 1, build: [['node', 'build.mjs']], capture: ['node', 'capture.mjs'], timeoutSeconds: 60 }));
        await writeFile(join(repo, 'build.mjs'), BUILD);
        await writeFile(join(repo, 'capture.mjs'), CAPTURE);
        await writeFile(join(repo, 'screen.json'), screen('시작'));
        git(repo, 'add', '.');
        git(repo, 'commit', '-m', 'main screen');
        const base = git(repo, 'rev-parse', 'HEAD');
        git(repo, 'checkout', '-b', 'feature');
        await writeFile(join(repo, 'screen.json'), screen('지금 시작'));
        git(repo, 'commit', '-am', 'new label');

        assert.equal(await runQa(['baseline', '--at', 'main'], io), 0, logs.join('\n'));
        const worktree = join(repo, '.rusty', 'worktrees', base.slice(0, 12));
        assert.equal(await readFile(join(worktree, 'built.txt'), 'utf8'), 'ok');
        assert.match(await readFile(join(repo, '.rusty', 'baselines', base, 'home.json'), 'utf8'), /"시작"/);
        assert.equal(await runQa(['baseline', '--at', 'main'], io), 2);
        assert.match(logs.join('\n'), /이미 기준 화면이 있습니다/);

        logs.length = 0;
        assert.equal(await runQa(['worktree', 'list'], io), 0);
        assert.deepEqual(logs, [base.slice(0, 12) + '\t빌드됨\t기준 화면 있음\tmain screen']);

        assert.equal(await runQa(['capture', '--out', 'qa-captures'], io), 0);
        assert.equal(await runQa(['compare', '--captures', 'qa-captures', '--fail-on-change'], io), 1);
        const markdown = await readFile(join(repo, 'qa-report', 'report.md'), 'utf8');
        assert.match(markdown, /\| c1 \| \[data-testid=cta\] \| 텍스트 \| 시작 \| 지금 시작 \| 텍스트 다름 \|/);
        const report = JSON.parse(await readFile(join(repo, 'qa-report', 'report.json'), 'utf8')) as { entries: { result: { elements: { after: Record<string, { text: string }> } } }[] };
        assert.equal(report.entries[0]!.result.elements.after['0']!.text, '지금 시작');

        // 삭제해도 기록은 남아 복원 대상으로 보인다.
        logs.length = 0;
        assert.equal(await runQa(['worktree', 'remove', base], io), 0);
        assert.equal(await exists(worktree), false);
        assert.ok(!git(repo, 'worktree', 'list').includes(base.slice(0, 7)));
        assert.equal(await runQa(['worktree', 'list'], io), 0);
        assert.match(logs.at(-1)!, /삭제됨\(복원 가능\)\t기준 화면 있음/);
        assert.equal(await runQa(['worktree', 'restore', 'main'], io), 0);
        assert.equal(await readFile(join(worktree, 'built.txt'), 'utf8'), 'ok');

        // --remove-after와 --force: 다시 만들고 끝나면 폴더를 지운다.
        assert.equal(await runQa(['baseline', '--at', base, '--force', '--remove-after'], io), 0);
        assert.equal(await exists(worktree), false);

        assert.equal(await runQa(['worktree', 'remove', '--all', '--purge'], io), 0);
        logs.length = 0;
        assert.equal(await runQa(['worktree', 'list'], io), 0);
        assert.deepEqual(logs, ['관리 중인 작업 폴더가 없습니다.']);
        assert.deepEqual(await readdir(join(repo, '.rusty', 'worktrees')), []);

        assert.equal(await runQa(['baseline', '--at', 'no-such-ref'], io), 2);
        assert.equal(await runQa(['baseline', '--at', '--all'], io), 2);
        assert.equal(await runQa(['worktree', 'nope'], io), 2);
    }
    finally {
        git(repo, 'worktree', 'prune');
        await rm(repo, { recursive: true, force: true });
    }
});

void test('qa config rejects unsafe paths and shell metacharacters', async () => {
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'rusty-qa-config-')));
    const logs: string[] = [];
    const io = { cwd: repo, log: (m: string) => logs.push(m), error: (m: string) => logs.push('ERR ' + m) };
    try {
        git(repo, 'init', '-b', 'main');
        await writeFile(join(repo, 'rusty-qa.config.json'), JSON.stringify({ schema: 'rusty-design/qa-config', version: 1, store: '../outside', build: [], capture: ['node', 'x.mjs'] }));
        assert.equal(await runQa(['capture'], io), 2);
        assert.match(logs.join('\n'), /저장소 안의 상대 경로/);
        await writeFile(join(repo, 'rusty-qa.config.json'), JSON.stringify({ schema: 'rusty-design/qa-config', version: 1, build: [], capture: ['node', 'x.mjs&calc'] }));
        logs.length = 0;
        assert.equal(await runQa(['capture'], io), 2);
        if (process.platform === 'win32')
            assert.match(logs.join('\n'), /실행할 수 없는 인자/);
        await rm(join(repo, 'rusty-qa.config.json'));
        logs.length = 0;
        assert.equal(await runQa(['capture'], io), 2);
        assert.match(logs.join('\n'), /rusty-qa\.config\.json를 읽지 못했습니다/);
    }
    finally {
        await rm(repo, { recursive: true, force: true });
    }
});
