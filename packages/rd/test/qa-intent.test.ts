import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, createNode, type DesignNode } from '../core/index.ts';
import { classifyAgainstIntent, compareRecords, findIntentFrame, intentIdentifier, intentRecord, recordToDocument, renderIntentMarkdown, screenBaseName } from '../compare/index.ts';
import { baseStyle, element, record } from './qa-helpers.ts';

function node(kind: DesignNode['kind'], patch: Partial<DesignNode>): DesignNode {
    return { ...createNode(kind), strokeWidth: 0, ...patch };
}

/** 기획: 결제 버튼(초록, 120×40), 제목(24px), 안내(빨강), 배너(구현에 없음) */
function design() {
    const doc = createDocument();
    const page = doc.pages[0]!;
    const frame = { ...page.frames[0]!, name: 'checkout', width: 800, height: 600 };
    page.frames = [frame];
    page.nodes = [
        node('rectangle', { name: '@cta 결제 버튼', x: 24, y: 24, width: 120, height: 40, fill: '#16a34a', radius: 6, frameId: frame.id }),
        node('text', { name: '@title', x: 24, y: 100, width: 200, height: 32, text: '결제', fontSize: 24, fontWeight: 700, fill: '#111111', frameId: frame.id }),
        node('text', { name: '@notice', x: 24, y: 160, width: 300, height: 20, text: '환불 불가', fontSize: 14, fontWeight: 400, fill: '#dc2626', frameId: frame.id }),
        node('rectangle', { name: '@banner', x: 0, y: 560, width: 800, height: 40, fill: '#fde047', radius: 0, frameId: frame.id }),
    ];
    return doc;
}

const radius6 = '6px 6px 6px 6px';
function screen(cta: { bg: string; w: number }, titleSize: string, price: string) {
    return record('checkout@800x600', [
        element(0, { testId: 'cta', kind: 'box', box: { x: 24, y: 24, w: cta.w, h: 40 }, style: { ...baseStyle, backgroundColor: cta.bg, borderRadius: radius6 } }),
        element(1, { testId: 'title', kind: 'text', text: '결제', box: { x: 24, y: 100, w: 200, h: 32 }, style: { ...baseStyle, color: 'rgb(17, 17, 17)', fontSize: titleSize, fontWeight: '700' } }),
        element(2, { testId: 'notice', kind: 'text', text: '환불 불가', box: { x: 24, y: 160, w: 300, h: 20 }, style: { ...baseStyle, color: 'rgb(17, 17, 17)', fontSize: '14px', fontWeight: '400' } }),
        element(3, { testId: 'price', kind: 'text', text: price, box: { x: 24, y: 200, w: 100, h: 20 } }),
    ], { width: 800, height: 600 });
}

void test('Frames are found by screen name and node names carry identifiers', () => {
    const doc = design();
    assert.equal(screenBaseName('checkout@1440x960'), 'checkout');
    assert.equal(findIntentFrame(doc, 'checkout@800x600')!.frame.name, 'checkout');
    assert.equal(findIntentFrame(doc, 'other@800x600'), null);
    assert.deepEqual(intentIdentifier('@cta 결제 버튼'), { id: 'cta' });
    assert.deepEqual(intentIdentifier('글자 · [data-ui-id=editor.header]'), { id: 'editor.header', attribute: 'data-ui-id' });
    assert.deepEqual(intentIdentifier('[data-testid=x]'), { id: 'x' });
    assert.equal(intentIdentifier('그냥 사각형'), null);
    const found = findIntentFrame(doc, 'checkout@800x600')!;
    const intent = intentRecord(doc, found.pageId, found.frame, 'checkout@800x600');
    assert.deepEqual(intent.elements.map(e => [e.testId, e.kind, e.style.backgroundColor || e.style.color]), [['cta', 'box', 'rgb(22, 163, 74)'], ['title', 'text', 'rgb(17, 17, 17)'], ['notice', 'text', 'rgb(220, 38, 38)'], ['banner', 'box', 'rgb(253, 224, 71)']]);
});

void test('Changes are classified against the intent: intended, regressed, still off, not applied and outside intent', () => {
    const doc = design();
    const base = screen({ bg: 'rgb(37, 99, 235)', w: 100 }, '24px', '1,000원');
    const head = screen({ bg: 'rgb(22, 163, 74)', w: 110 }, '20px', '2,000원 할인');
    const found = findIntentFrame(doc, head.name)!;
    const intent = intentRecord(doc, found.pageId, found.frame, head.name, head.environment.viewport);
    const result = classifyAgainstIntent(compareRecords(base, head), base, head, intent, found.frame.name);
    const items = result.items.map(item => [item.category, item.change.label, item.change.type + (item.change.property ? ':' + item.change.property : ''), item.expected ?? null]);
    assert.deepEqual(items.sort(), [
        ['intended', '[data-testid=cta]', 'style:backgroundColor', null],
        ['not-applied', '[data-testid=notice]', 'style:color', 'rgb(220, 38, 38)'],
        ['not-applied', '[data-testid=banner]', 'removed', null],
        ['outside-intent', '[data-testid=price]', 'text', null],
        ['regressed', '[data-testid=title]', 'style:fontSize', '24px'],
        ['still-off', '[data-testid=cta]', 'resized', '120×40'],
    ].sort());
    assert.deepEqual(result.summary, { intended: 1, regressed: 1, 'still-off': 1, 'outside-intent': 1, 'not-applied': 2 });
    assert.deepEqual(result.items.map(item => item.id), result.items.map((_, i) => 'i' + (i + 1)));
    const banner = result.items.find(item => item.change.type === 'removed')!;
    assert.deepEqual(banner.box, { side: 'intent', x: 0, y: 560, w: 800, h: 40 }); // 구현에 없는 기획 요소는 기획 위치
    assert.equal(result.items.find(item => item.category === 'regressed')!.box!.side, 'after');
    assert.equal(result.coverage, 0.75);
    const markdown = renderIntentMarkdown(result);
    assert.match(markdown, /### 기획 대비 \(checkout\)/);
    assert.match(markdown, /기획 요소 짝 비율 75% · 의도함 1 · 잘못됨 1 · 여전히 다름 1 · 미반영 2 · 기획 밖 1/);
    assert.match(markdown, /\| 잘못됨 \| \[data-testid=title\] \| style fontSize \| 24px → 20px \| 24px \|/);
    assert.ok(markdown.indexOf('잘못됨 |') < markdown.indexOf('의도함 |'));
});

void test('A document converted from a capture is a perfect intent for the same screen', () => {
    const head = screen({ bg: 'rgb(22, 163, 74)', w: 120 }, '24px', '1,000원');
    head.elements[1]!.testIdAttribute = 'data-ui-id';
    const converted = recordToDocument(head);
    const frame = converted.document.pages[0]!.frames[0]!;
    const intent = intentRecord(converted.document, converted.pageId, frame, head.name, head.environment.viewport);
    assert.equal(intent.elements.length, head.elements.length); // 상자+글자 노드가 요소 하나로 합쳐짐
    const result = classifyAgainstIntent(compareRecords(head, head), head, head, intent, frame.name);
    assert.deepEqual(result.items.map(item => [item.category, item.change.label, item.change.type, item.change.property ?? '']), []);
    assert.equal(result.coverage, 1);
});

void test('Displayed text applies text-transform, and qa diff --intent prints the intent section', async () => {
    const { displayText } = await import('../compare/index.ts');
    assert.equal(displayText(element(0, { kind: 'text', text: 'Frame', style: { ...baseStyle, textTransform: 'uppercase' } })), 'FRAME');
    assert.equal(displayText(element(0, { kind: 'text', text: 'hello world', style: { ...baseStyle, textTransform: 'capitalize' } })), 'Hello World');
    assert.equal(displayText(element(0, { text: null })), null);

    const { mkdtemp, writeFile, rm, realpath } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { runQa } = await import('../cli/qa.ts');
    const { serializeDocument } = await import('../core/index.ts');
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'rusty-intent-')));
    const logs: string[] = [];
    const io = { cwd: dir, log: (m: string) => logs.push(m), error: (m: string) => logs.push('ERR ' + m) };
    try {
        await writeFile(join(dir, 'base.json'), JSON.stringify(screen({ bg: 'rgb(37, 99, 235)', w: 100 }, '24px', '1,000원')));
        await writeFile(join(dir, 'head.json'), JSON.stringify(screen({ bg: 'rgb(22, 163, 74)', w: 110 }, '20px', '2,000원 할인')));
        await writeFile(join(dir, 'design.rusty.json'), serializeDocument(design()));
        assert.equal(await runQa(['diff', 'base.json', 'head.json', '--no-pixels', '--intent', 'design.rusty.json'], io), 0, logs.join('\n'));
        assert.match(logs.join('\n'), /### 기획 대비 \(checkout\)/);
        assert.match(logs.join('\n'), /\| 잘못됨 \| \[data-testid=title\] \| style fontSize \| 24px → 20px \| 24px \|/);
        const other = design();
        other.pages[0]!.frames[0]!.name = 'other';
        await writeFile(join(dir, 'other.rusty.json'), serializeDocument(other));
        logs.length = 0;
        assert.equal(await runQa(['diff', 'base.json', 'head.json', '--no-pixels', '--intent', 'other.rusty.json'], io), 0);
        assert.match(logs.join('\n'), /ERR 기획 화면 없음: checkout@800x600/);
        await writeFile(join(dir, 'broken.rusty.json'), '{"version":2}');
        assert.equal(await runQa(['diff', 'base.json', 'head.json', '--intent', 'broken.rusty.json'], io), 2);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
