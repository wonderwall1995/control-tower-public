import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lintScreen, markNewFindings, renderLintMarkdown } from '../compare/index.ts';
import { baseStyle, element, record } from './qa-helpers.ts';

void test('Clipped text and horizontal overflow are defects', () => {
    const r = record('o', [
        element(0, { kind: 'text', text: '아주 긴 제목', box: { x: 0, y: 0, w: 300, h: 20 }, clip: { x: 0, y: 0, w: 200, h: 40 } }),
        element(1, { kind: 'text', text: '안 잘림', box: { x: 0, y: 50, w: 100, h: 20 }, clip: { x: 0, y: 0, w: 200, h: 400 } }),
        element(2, { box: { x: 0, y: 100, w: 1600, h: 20 } }),
    ], { width: 1440, height: 900 });
    r.document.width = 1600;
    const findings = lintScreen(r);
    assert.deepEqual(findings.map(f => [f.rule, f.severity, f.element]), [['clipped-text', 'warn', 0], ['horizontal-overflow', 'warn', 2]]);
    assert.match(findings[1]!.message, /문서 폭 1600px > 화면 폭 1440px/);
});

/** 소유 지도: 4×4칸(간격 10), cells로 맨 위 요소 지정 */
function owned(elements: ReturnType<typeof element>[], cells: number[]) {
    const r = record('v', elements, { width: 40, height: 40 });
    r.ownership = { step: 10, cols: 4, rows: 4, cells };
    return r;
}

void test('Occlusion names the occluder but ignores adjacent edges, transparent overlays and modals', () => {
    const covered = owned([
        element(0, { kind: 'text', text: '결제', box: { x: 0, y: 0, w: 40, h: 20 }, visibleRatio: 0.5 }),
        element(1, { box: { x: 0, y: 10, w: 40, h: 30 }, style: { ...baseStyle, backgroundColor: 'rgb(255, 255, 255)' } }),
    ], [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    const found = lintScreen(covered);
    assert.deepEqual(found.map(f => [f.rule, f.element, f.related]), [['occluded', 0, [1]]]);
    assert.match(found[0]!.message, /보이는 비율 50%/);

    // 맞닿은 이웃: 상자가 겹치지 않는데 경계 칸 중심이 이웃에 걸림
    const adjacent = owned([
        element(0, { kind: 'text', text: '1', box: { x: 0, y: 0, w: 40, h: 19.6 }, visibleRatio: 0.5 }),
        element(1, { kind: 'text', text: '2', box: { x: 0, y: 19.6, w: 40, h: 20 } }),
    ], [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    assert.deepEqual(lintScreen(adjacent), []);

    const transparent = owned([covered.elements[0]!, element(1, { box: { x: 0, y: 0, w: 40, h: 40 }, style: { ...baseStyle, borderWidth: '1px 1px 1px 1px', borderStyle: 'dashed dashed dashed dashed' } })], covered.ownership.cells);
    assert.deepEqual(lintScreen(transparent), []);

    const modal = owned([covered.elements[0]!, element(1, { role: 'dialog', box: { x: 0, y: 10, w: 40, h: 30 }, topLayer: { backdrop: 'rgba(0, 0, 0, 0.3)' }, style: { ...baseStyle, backgroundColor: 'rgb(255, 255, 255)' } })], covered.ownership.cells);
    assert.deepEqual(lintScreen(modal), []);
});

void test('Near colors point at the rare color once; palette tokens flag off-palette colors', () => {
    const color = (value: string) => ({ ...baseStyle, backgroundColor: value });
    const elements = [
        ...Array.from({ length: 5 }, (_, i) => element(i, { box: { x: i * 50, y: 0, w: 40, h: 40 }, style: color('rgb(228, 224, 219)') })),
        ...Array.from({ length: 3 }, (_, i) => element(5 + i, { box: { x: i * 50, y: 100, w: 40, h: 40 }, style: color('rgb(226, 224, 220)') })),
        element(8, { box: { x: 0, y: 200, w: 40, h: 40 }, style: color('rgb(227, 226, 222)') }),
        element(9, { box: { x: 0, y: 300, w: 40, h: 40 }, style: color('rgb(214, 90, 49)') }),
    ];
    const findings = lintScreen(record('c', elements));
    assert.deepEqual(findings.filter(f => f.rule === 'near-color').map(f => f.label), ['#e2e0dc (3곳)', '#e3e2de (1곳)']);
    assert.match(findings.find(f => f.label === '#e3e2de (1곳)')!.message, /자주 쓰는 #e2e0dc\(3곳\)/); // 가장 가까운 더 흔한 색 하나에만
    const palette = lintScreen(record('c', elements), { palette: ['#e4e0db', '#e2e0dc', '#e3e2de'] });
    assert.deepEqual(palette.filter(f => f.rule === 'off-palette').map(f => f.label), ['#d65a31 (1곳)']);
});

void test('Near alignment, uneven spacing and near font sizes; centered siblings are aligned', () => {
    const row = [
        element(0, { parent: -1, box: { x: 10, y: 10, w: 34, h: 34 } }),
        element(1, { parent: -1, box: { x: 50, y: 10, w: 34, h: 34 } }),
        element(2, { parent: -1, box: { x: 90, y: 12, w: 34, h: 30 } }), // 가운데(27)는 같다 → 정렬됨
        element(3, { parent: -1, box: { x: 130, y: 12, w: 34, h: 34 } }), // 위 2px 어긋남
    ];
    const aligned = lintScreen(record('a', row));
    assert.deepEqual(aligned.filter(f => f.rule === 'near-alignment').map(f => [f.element, f.message.split(' — ')[0]]), [[3, '위 12px']]);

    const list = [0, 48, 96, 146, 194].map((y, i) => element(i, { box: { x: 0, y, w: 100, h: 40 } })); // 간격 8,8,10,8
    const spacing = lintScreen(record('s', list));
    assert.deepEqual(spacing.filter(f => f.rule === 'uneven-spacing').map(f => [f.element, f.related]), [[3, [2]]]);

    const texts = [...Array.from({ length: 6 }, (_, i) => element(i, { kind: 'text', text: 't', box: { x: 0, y: i * 30, w: 10, h: 10 }, style: { ...baseStyle, fontSize: '12px' } })), element(6, { kind: 'text', text: 'u', box: { x: 300, y: 0, w: 10, h: 10 }, style: { ...baseStyle, fontSize: '11px' } })];
    assert.deepEqual(lintScreen(record('f', texts)).filter(f => f.rule === 'near-font-size').map(f => f.label), ['11px (1곳)']);
});

void test('New findings are marked against the baseline and rendered fix-first', () => {
    const base = lintScreen(record('n', [element(0, { kind: 'text', text: '긴 글', box: { x: 0, y: 0, w: 300, h: 20 }, clip: { x: 0, y: 0, w: 200, h: 40 } })]));
    const head = lintScreen(record('n', [
        element(0, { kind: 'text', text: '긴 글', box: { x: 0, y: 0, w: 300, h: 20 }, clip: { x: 0, y: 0, w: 200, h: 40 } }),
        element(1, { testId: 'new', kind: 'text', text: '새 글', box: { x: 0, y: 50, w: 300, h: 20 }, clip: { x: 0, y: 0, w: 200, h: 400 } }),
    ]));
    const marked = markNewFindings(head, base);
    assert.deepEqual(marked.map(f => [f.label, f.isNew]), [['div "긴 글" (body>div:1)', false], ['[data-testid=new]', true]]);
    const markdown = renderLintMarkdown(marked, '점검');
    assert.match(markdown, /결함 2 · 일관성 0 · 새로 생김 1/);
    assert.ok(markdown.indexOf('[data-testid=new]') < markdown.indexOf('긴 글'));
    assert.match(renderLintMarkdown([]), /발견 없음/);
});

void test('qa lint prints findings and exits 1 when there are defects', async () => {
    const { mkdtemp, writeFile, rm, realpath } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { runQa } = await import('../cli/qa.ts');
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'rusty-lint-')));
    const logs: string[] = [];
    const io = { cwd: dir, log: (m: string) => logs.push(m), error: (m: string) => logs.push('ERR ' + m) };
    try {
        await writeFile(join(dir, 'cut.json'), JSON.stringify(record('cut', [element(0, { kind: 'text', text: '잘림', box: { x: 0, y: 0, w: 300, h: 20 }, clip: { x: 0, y: 0, w: 200, h: 40 } })])));
        await writeFile(join(dir, 'ok.json'), JSON.stringify(record('ok', [element(0)])));
        assert.equal(await runQa(['lint', 'cut.json'], io), 1);
        assert.match(logs.join('\n'), /### 디자인 점검: cut/);
        assert.match(logs.join('\n'), /\| l1 \| 잘린 글자 \|/);
        assert.equal(await runQa(['lint', 'ok.json', '--json'], io), 0);
        assert.equal(logs.at(-1), '[]');
        assert.equal(await runQa(['lint'], io), 2);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
