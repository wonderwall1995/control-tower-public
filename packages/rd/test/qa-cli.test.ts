import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runQa } from '../cli/qa.ts';
import { createImage } from '../compare/index.ts';
import { encodePng, readPng } from '../compare/png.ts';
import { element, record } from './qa-helpers.ts';

function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

void test('qa run saves baselines on main and compares a PR against its merge-base', async () => {
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'rusty-qa-')));
    const logs: string[] = [];
    const io = { cwd: repo, log: (m: string) => logs.push(m), error: (m: string) => logs.push('ERR ' + m) };
    const writeCapture = async (name: string, elements: ReturnType<typeof element>[]) => {
        await mkdir(join(repo, 'qa-captures'), { recursive: true });
        await writeFile(join(repo, 'qa-captures', name + '.json'), JSON.stringify(record(name, elements)));
    };
    try {
        git(repo, 'init', '-b', 'main');
        git(repo, 'config', 'user.email', 'qa@example.invalid');
        git(repo, 'config', 'user.name', 'qa');
        await writeFile(join(repo, '.gitignore'), 'qa-captures/\n.rusty/\nqa-report/\n');
        git(repo, 'add', '.');
        git(repo, 'commit', '-m', 'base');
        const base = git(repo, 'rev-parse', 'HEAD');
        await writeCapture('home', [element(0, { testId: 'cta', kind: 'text', text: '시작' })]);
        await writeCapture('about', [element(0, { testId: 'title', kind: 'text', text: '소개' })]);
        assert.equal(await runQa(['run', '--captures', 'qa-captures'], io), 0);
        assert.match(logs.join('\n'), /기준 화면 저장: 2개/);
        JSON.parse(await readFile(join(repo, '.rusty', 'baselines', base, 'home.json'), 'utf8'));

        // main이 앞으로 가도 PR은 merge-base(base)와 비교한다.
        git(repo, 'checkout', '-b', 'feature');
        await writeFile(join(repo, 'feature.txt'), 'x');
        git(repo, 'add', '.');
        git(repo, 'commit', '-m', 'feature');
        git(repo, 'checkout', 'main');
        await writeFile(join(repo, 'main.txt'), 'y');
        git(repo, 'add', '.');
        git(repo, 'commit', '-m', 'main moves');
        git(repo, 'checkout', 'feature');
        await rm(join(repo, 'qa-captures'), { recursive: true });
        await writeCapture('home', [element(0, { testId: 'cta', kind: 'text', text: '지금 시작' })]);
        await writeCapture('settings', [element(0)]);
        assert.equal(await runQa(['run', '--captures', 'qa-captures'], io), 0);
        const report = JSON.parse(await readFile(join(repo, 'qa-report', 'report.json'), 'utf8')) as { baseCommit: string; entries: { name: string; status: string }[] };
        assert.equal(report.baseCommit, base);
        assert.deepEqual(report.entries.map(e => [e.name, e.status]), [['home', 'compared'], ['settings', 'no-baseline'], ['about', 'missing-capture']]);
        const markdown = await readFile(join(repo, 'qa-report', 'report.md'), 'utf8');
        assert.match(markdown, /\| \[data-testid=cta\] \| 텍스트 \| 시작 \| 지금 시작 \|/);
        assert.match(markdown, /캡처 누락/);
        assert.equal(await runQa(['compare', '--captures', 'qa-captures', '--fail-on-change'], io), 1);
        assert.equal(await runQa(['diff', 'qa-captures/home.json', join(repo, '.rusty', 'baselines', base, 'home.json')], io), 0);
        assert.equal(await runQa(['save', '--captures', 'qa-captures', '--commit', '../escape'], io), 2);
        assert.equal(await runQa(['compare', '--captures'], io), 2);
        assert.equal(await runQa(['nope'], io), 2);
    }
    finally {
        await rm(repo, { recursive: true, force: true });
    }
});

/** 흰 화면, dark면 왼쪽 위 10×10을 검게 */
function screenshot(dark: boolean): Buffer {
    const image = createImage(100, 100);
    image.data.fill(255);
    if (dark) {
        for (let y = 0; y < 10; y++) {
            for (let x = 0; x < 10; x++)
                image.data.fill(0, (y * 100 + x) * 4, (y * 100 + x) * 4 + 3);
        }
    }
    return encodePng(image);
}

void test('qa diff and compare add pixel differences when screenshots exist', async () => {
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'rusty-qa-px-')));
    const logs: string[] = [];
    const io = { cwd: repo, log: (m: string) => logs.push(m), error: (m: string) => logs.push('ERR ' + m) };
    const capture = async (dir: string, dark: boolean) => {
        await mkdir(join(repo, dir), { recursive: true });
        const r = record('home', [element(0, { tag: 'canvas', kind: 'image', testId: 'chart', box: { x: 0, y: 0, w: 50, h: 50 } })], { width: 100, height: 100 });
        await writeFile(join(repo, dir, 'home.json'), JSON.stringify(r));
        await writeFile(join(repo, dir, 'home.png'), screenshot(dark));
    };
    try {
        await capture('before', false);
        await capture('after', true);
        assert.equal(await runQa(['diff', 'before/home.json', 'after/home.json', '--diff-image', 'diff.png', '--fail-on-change'], io), 1);
        assert.match(logs.join('\n'), /\| \[data-testid=chart\] \| 픽셀 · 100px² · 구조 기록에 없는 차이 \|/);
        const diff = await readPng(join(repo, 'diff.png'));
        assert.deepEqual([diff.width, ...diff.data.subarray(0, 4)], [100, 255, 0, 0, 255]);
        logs.length = 0;
        assert.equal(await runQa(['diff', 'before/home.json', 'after/home.json', '--no-pixels', '--fail-on-change'], io), 0);

        // 깨진 PNG는 비교 실패로 알리고 구조 비교 결과는 유지한다.
        await writeFile(join(repo, 'after', 'home.png'), 'not a png');
        assert.equal(await runQa(['diff', 'before/home.json', 'after/home.json', '--json'], io), 0);
        assert.match(logs.join('\n'), /ERR 픽셀 비교 실패\(home\)/);
        assert.match(logs.join('\n'), /스크린샷을 읽지 못해/);

        git(repo, 'init', '-b', 'main');
        git(repo, 'config', 'user.email', 'qa@example.invalid');
        git(repo, 'config', 'user.name', 'qa');
        await writeFile(join(repo, '.gitignore'), '*\n');
        git(repo, 'commit', '--allow-empty', '-m', 'base');
        await capture('after', true);
        assert.equal(await runQa(['save', '--captures', 'before'], io), 0);
        git(repo, 'checkout', '-b', 'feature');
        assert.equal(await runQa(['compare', '--captures', 'after', '--fail-on-change'], io), 1);
        const markdown = await readFile(join(repo, 'qa-report', 'report.md'), 'utf8');
        assert.match(markdown, /픽셀: 차이 100px \(1%\)/);
        await readPng(join(repo, 'qa-report', 'home.diff.png'));
        assert.match(markdown, /\[PR\]\(evidence\/home\/c1-after\.png\)/);
        const crop = await readPng(join(repo, 'qa-report', 'evidence', 'home', 'c1-after.png'));
        assert.deepEqual([crop.width, crop.height], [58, 58]); // 50×50 상자 + 여백 8 (이미지 안쪽만)
    }
    finally {
        await rm(repo, { recursive: true, force: true });
    }
});

void test('qa doc converts a record into a Rusty-Design document with a conversion report', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'rusty-qa-doc-')));
    const logs: string[] = [];
    const io = { cwd: dir, log: (m: string) => logs.push(m), error: (m: string) => logs.push('ERR ' + m) };
    try {
        await writeFile(join(dir, 'home.json'), JSON.stringify(record('home', [element(0, { testId: 'cta', kind: 'text', text: '시작' }), element(1, { tag: 'img', kind: 'image' })])));
        assert.equal(await runQa(['doc', 'home.json', '--out', 'doc'], io), 0, logs.join('\n'));
        const document = JSON.parse(await readFile(join(dir, 'doc', 'home.rusty.json'), 'utf8')) as { version: number; pages: { nodes: { kind: string; text: string }[] }[] };
        assert.equal(document.version, 2);
        assert.deepEqual(document.pages[0]!.nodes.map(n => n.kind), ['text', 'rectangle']);
        const report = JSON.parse(await readFile(join(dir, 'doc', 'home.conversion.json'), 'utf8')) as { losses: { code: string }[] };
        assert.deepEqual(report.losses.map(l => l.code), ['text-wrap', 'image-placeholder']); // 높이 40 > 줄 높이 24 × 1.5
        assert.match(await readFile(join(dir, 'doc', 'home.conversion.md'), 'utf8'), /\| image-placeholder \| 1 \|/);
        assert.equal(await runQa(['doc'], io), 2);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
