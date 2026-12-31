import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorDistance, compareRecords, describeElement, matchElements, parseScreenRecord, renderMarkdownReport, stableId } from '../compare/index.ts';
import { markUnstable } from '../capture-web/index.ts';
import { baseStyle, element, record } from './qa-helpers.ts';

void test('Identical screens report no differences', () => {
    const elements = [element(0, { kind: 'text', text: '결제', role: 'button', tag: 'button' }), element(1)];
    const result = compareRecords(record('a', elements), record('a', structuredClone(elements)));
    assert.equal(result.comparable, true);
    assert.deepEqual(result.changes, []);
    assert.equal(result.summary.matched, 2);
    assert.match(renderMarkdownReport(result), /차이 없음/);
});

void test('Matching prefers test ids, then ids, then fingerprints with confidence', () => {
    const before = [
        element(0, { testId: 'pay', kind: 'text', text: '결제' }),
        element(1, { id: 'logo', kind: 'image' }),
        element(2, { kind: 'text', text: '장바구니 비우기', path: 'body>main:1>p:1' }),
    ];
    const after = [
        element(0, { kind: 'text', text: '장바구니 비우기', path: 'body>main:1>p:1', box: { x: 0, y: 300, w: 100, h: 40 } }),
        element(1, { id: 'logo', kind: 'image', path: 'body>header:1>img:1' }),
        element(2, { testId: 'pay', kind: 'text', text: '지금 결제', path: 'body>section:1' }),
    ];
    const match = matchElements(before, after);
    assert.deepEqual(match.pairs.map(p => [p.before, p.after, p.via]), [[0, 2, 'testId'], [1, 1, 'id'], [2, 0, 'features']]);
    assert.ok(match.pairs[2]!.confidence > 0.75 && match.pairs[2]!.confidence < 1);
    assert.deepEqual([match.added, match.removed], [[], []]);
});

void test('Elements of a different kind are never paired', () => {
    const match = matchElements([element(0, { kind: 'image' })], [element(0, { kind: 'text', text: 'x' })]);
    assert.deepEqual([match.pairs.length, match.removed, match.added], [0, [0], [0]]);
});

void test('Style, size, text, visibility and position changes are detected with tolerances', () => {
    const before = [element(0, { testId: 'card', kind: 'box', style: { ...baseStyle, backgroundColor: 'rgb(255, 255, 255)' } }),
        element(1, { testId: 'title', kind: 'text', text: '주문 3건', parent: 0 }),
        element(2, { testId: 'cta', kind: 'text', text: '결제하기', visibleRatio: 1 })];
    const after = structuredClone(before);
    after[0]!.style.backgroundColor = 'rgb(255, 255, 254)'; // ΔE 미만: 무시
    after[0]!.box.w = 120;
    after[1]!.text = '주문 12건';
    after[1]!.style.fontWeight = '700';
    after[2]!.style.color = 'rgb(37, 99, 235)';
    after[2]!.visibleRatio = 0.4;
    after[2]!.box.x = 0.5; // 1px 이하: 무시
    const result = compareRecords(record('page', before), record('page', after));
    const kinds = result.changes.map(c => [c.label, c.type, c.property ?? '', c.severity]);
    assert.deepEqual(kinds, [
        ['[data-testid=card]', 'resized', '', 'change'],
        ['[data-testid=title]', 'style', 'fontWeight', 'change'],
        ['[data-testid=title]', 'text', '', 'minor'],
        ['[data-testid=cta]', 'style', 'color', 'change'],
        ['[data-testid=cta]', 'visibility', '', 'change'],
    ]);
    const color = result.changes.find(c => c.property === 'color')!;
    assert.ok(color.delta! > 10);
    assert.equal(result.changes.find(c => c.type === 'visibility')!.note, '더 가려짐');
    assert.equal(result.summary.changes, 4);
    assert.match(renderMarkdownReport(result), /\| \[data-testid=cta\] \| 스타일 color · ΔE/);
});

void test('Children moving with their parent are minor; unstable elements are downgraded', () => {
    const before = [element(0, { testId: 'panel' }), element(1, { testId: 'child', parent: 0, box: { x: 10, y: 10, w: 20, h: 20 } }), element(2, { testId: 'clock', kind: 'text', text: '10:00' })];
    const after = structuredClone(before);
    after[0]!.box.y += 30;
    after[1]!.box.y += 30;
    after[2]!.text = '날짜';
    after[2]!.unstable = true;
    const result = compareRecords(record('p', before), record('p', after));
    const moved = result.changes.filter(c => c.type === 'moved');
    assert.deepEqual(moved.map(c => [c.label, c.severity]), [['[data-testid=panel]', 'change'], ['[data-testid=child]', 'minor']]);
    const clock = result.changes.find(c => c.label === '[data-testid=clock]')!;
    assert.deepEqual([clock.severity, clock.note], ['minor', '흔들리는 요소']);
});

void test('Added and removed elements and viewport mismatch', () => {
    const result = compareRecords(record('p', [element(0, { testId: 'old' })]), record('p', [element(0, { testId: 'new', kind: 'image' })]));
    assert.deepEqual(result.changes.map(c => c.type).sort(), ['added', 'removed']);
    const mismatch = compareRecords(record('p', [element(0)]), record('p', [element(0)], { width: 390, height: 844 }));
    assert.equal(mismatch.comparable, false);
    assert.equal(mismatch.changes.length, 0);
    assert.match(renderMarkdownReport(mismatch), /화면 크기가 다릅니다/);
});

void test('Masked text is not compared', () => {
    const before = [element(0, { testId: 'user', kind: 'text', text: null, masked: true })];
    const result = compareRecords(record('p', before), record('p', structuredClone(before)));
    assert.deepEqual(result.changes, []);
});

void test('Color distance reads rgb, rgba and transparent', () => {
    assert.equal(colorDistance('rgb(0, 0, 0)', 'rgb(0, 0, 0)'), 0);
    assert.ok(colorDistance('rgb(0, 0, 0)', 'rgb(255, 255, 255)')! > 99);
    assert.ok(colorDistance('rgba(0, 0, 0, 0)', 'transparent')! < 0.001);
    assert.ok(colorDistance('rgb(255 0 0 / 50%)', 'rgba(255, 0, 0, 0.5)')! < 0.001);
    assert.equal(colorDistance('red', 'blue'), null);
});

void test('Record parsing rejects foreign or malformed data', () => {
    assert.throws(() => parseScreenRecord({ schema: 'other' }), /형식이 아닙니다/);
    assert.throws(() => parseScreenRecord({ ...record('p', []), version: 2 }), /버전/);
    const broken = record('p', [element(1)]);
    assert.throws(() => parseScreenRecord(broken), /요소 0/);
    assert.equal(parseScreenRecord(JSON.parse(JSON.stringify(record('p', [element(0)])))).name, 'p');
});

void test('Second capture marks changed elements as unstable', () => {
    const first = record('p', [element(0, { kind: 'text', text: '10:00:01' }), element(1)]);
    const second = record('p', [element(0, { kind: 'text', text: '10:00:02' }), element(1), element(2, { path: 'body>div:9' })]);
    const marked = markUnstable(first, second);
    assert.deepEqual(marked.elements.map(e => e.unstable), [true, false, true]);
});

void test('Matching records why pairs were made and why elements stayed unmatched', () => {
    const before = [
        element(0, { kind: 'text', text: '결제하기', role: 'button', tag: 'button', path: 'body>main:1>button:1' }),
        element(1, { kind: 'text', text: '결제', role: 'button', tag: 'button', path: 'body>main:1>button:2', box: { x: 0, y: 300, w: 100, h: 40 } }),
        element(2, { kind: 'image', tag: 'img', path: 'body>img:1' }),
        element(3, { testId: 'logo' }),
    ];
    const after = [
        element(0, { kind: 'text', text: '결제하기', role: 'button', tag: 'button', path: 'body>main:1>button:1', box: { x: 0, y: 4, w: 100, h: 40 } }),
        element(1, { testId: 'logo' }),
    ];
    const result = compareRecords(record('a', before), record('a', after));
    const byFeatures = result.pairs.find(p => p.via === 'features')!;
    assert.equal(byFeatures.before, 0);
    assert.equal(byFeatures.reason.parts!.text, 1);
    assert.equal(byFeatures.reason.parts!.path, 1);
    assert.equal(byFeatures.reason.runnerUp!.side, 'before');
    assert.equal(byFeatures.reason.runnerUp!.index, 1);
    assert.ok(byFeatures.reason.runnerUp!.score < byFeatures.reason.score!);
    assert.deepEqual(result.pairs.find(p => p.via === 'testId')!.reason, { key: 'logo' });
    assert.deepEqual(result.unmatched.removed.map(u => [u.index, u.best?.index, u.best?.taken]), [[1, 0, true], [2, undefined, undefined]]);
    const ids = result.changes.map(c => c.id);
    assert.deepEqual(ids, ids.map((_, i) => 'c' + (i + 1)));
    assert.ok(result.changes.every(c => c.rule));
    assert.equal(result.elements.before[2]!.tag, 'img');
    const markdown = renderMarkdownReport(result, { c1: { before: 'evidence/a/c1-before.png' } });
    assert.match(markdown, /\[이전\]\(evidence\/a\/c1-before\.png\)/);
    assert.match(markdown, /이전 #0 ↔ PR #0: 특징값 [\d.]+ \(텍스트 100% · 경로 100%.*차점 이전 #1/);
    assert.match(markdown, /이전 #1 짝 없음: 가장 가까운 상대 #0 [\d.]+\(이미 다른 짝\)/);
    assert.match(markdown, /이전 #2 짝 없음: 같은 종류의 상대 없음/);
});

void test('Invisible border colors are ignored and accessible names label and match icon elements', () => {
    const hidden = { ...baseStyle, borderColor: 'rgb(226, 224, 220) rgb(226, 224, 220) rgb(226, 224, 220) rgb(226, 224, 220)' };
    const shown = { ...hidden, borderWidth: '1px 1px 1px 1px', borderStyle: 'solid solid solid solid' };
    const before = [element(0, { testId: 'a', style: hidden }), element(1, { testId: 'b', style: shown }), element(2, { kind: 'control', tag: 'button', role: 'button', text: '', name: '열기', path: 'body>button:1' })];
    const after = [
        element(0, { testId: 'a', style: { ...hidden, borderColor: baseStyle.borderColor } }),
        element(1, { testId: 'b', style: { ...shown, borderColor: baseStyle.borderColor } }),
        element(2, { kind: 'control', tag: 'button', role: 'button', text: '', name: '열기', path: 'body>div:1>button:1', box: { x: 300, y: 300, w: 34, h: 34 } }),
    ];
    const result = compareRecords(record('a', before), record('a', after));
    assert.deepEqual(result.changes.filter(c => c.property === 'borderColor').map(c => c.label), ['[data-testid=b]']);
    const icon = result.pairs.find(p => p.after === 2)!;
    assert.equal(icon.reason.parts!.text, 1);
    assert.ok(result.changes.some(c => c.label === 'button "열기" (body>div:1>button:1)' && c.type === 'moved'));
    assert.equal(describeElement({ ...after[0]!, testIdAttribute: 'data-ui-id' }), '[data-ui-id=a]');
});

void test('Elements with different identifiers are never paired by features; text to icon with the same name is minor; reports group by region', () => {
    const before = [
        element(0, { role: 'banner', tag: 'header', path: 'body>header:1', box: { x: 0, y: 0, w: 800, h: 50 } }),
        element(1, { parent: 0, testId: 'page.width', testIdAttribute: 'data-ui-id', tag: 'label', path: 'body>header:1>label:1' }),
        element(2, { parent: 0, kind: 'text', tag: 'button', role: 'button', text: '열기', path: 'body>header:1>button:1', testId: 'doc.open', testIdAttribute: 'data-ui-id' }),
        element(3, { role: 'complementary', tag: 'aside', path: 'body>aside:1', box: { x: 0, y: 100, w: 200, h: 400 } }),
        element(4, { parent: 3, kind: 'text', text: '레이어', path: 'body>aside:1>p:1', box: { x: 0, y: 120, w: 100, h: 20 } }),
    ];
    const after = [
        element(0, { role: 'banner', tag: 'header', path: 'body>header:1', box: { x: 0, y: 0, w: 800, h: 50 } }),
        element(1, { parent: 0, testId: 'frame.x', testIdAttribute: 'data-ui-id', tag: 'label', path: 'body>header:1>label:1' }),
        element(2, { parent: 0, kind: 'text', tag: 'button', role: 'button', text: '', name: '열기', path: 'body>header:1>button:1', testId: 'doc.open', testIdAttribute: 'data-ui-id' }),
        element(3, { role: 'complementary', tag: 'aside', path: 'body>aside:1', box: { x: 0, y: 100, w: 200, h: 400 } }),
        element(4, { parent: 3, kind: 'text', text: '레이어 목록', path: 'body>aside:1>p:1', box: { x: 0, y: 120, w: 100, h: 20 } }),
    ];
    const result = compareRecords(record('a', before), record('a', after));
    assert.ok(!result.pairs.some(p => p.before === 1 || p.after === 1));
    assert.deepEqual(result.changes.filter(c => c.type === 'removed' || c.type === 'added').map(c => [c.type, c.label, c.region]), [
        ['removed', '[data-ui-id=page.width]', 'banner'], ['added', '[data-ui-id=frame.x]', 'banner'],
    ]);
    const icon = result.changes.find(c => c.label === '[data-ui-id=doc.open]')!;
    assert.deepEqual([icon.type, icon.severity, icon.note], ['text', 'minor', '표현 변경(글자 ↔ 아이콘)']);
    assert.equal(result.changes.find(c => c.to === '레이어 목록')!.region, 'complementary');
    const markdown = renderMarkdownReport(result);
    assert.match(markdown, /\| 영역 \| 변경 \| 약한 차이 \| 추가 \| 삭제 \| 요소 \|\n\| --- \| --- \| --- \| --- \| --- \| --- \|\n\| banner \| 2 \| 1 \| 1 \| 1 \| 3 \|\n\| complementary \| 1 \| 0 \| 0 \| 0 \| 1 \|/);
    assert.match(markdown, /### banner\n/);
    assert.match(markdown, /### complementary\n/);
});

void test('Repeated differences of one element show its label once', () => {
    const before = [element(0, { testId: 'x', kind: 'text', text: 'a' })];
    const after = [element(0, { testId: 'x', kind: 'text', text: 'b', box: { x: 30, y: 0, w: 140, h: 40 } })];
    const markdown = renderMarkdownReport(compareRecords(record('a', before), record('a', after)));
    assert.match(markdown, /\| c1 \| \[data-testid=x\] \| 이동/);
    assert.match(markdown, /\| c2 \| 〃 \| 크기/);
    assert.match(markdown, /\| c3 \| 〃 \| 텍스트/);
});

void test('식별자의 임의 값은 짝짓기를 막지 않고, 뜻이 다른 식별자는 여전히 다른 요소다', () => {
    for (const [id, stable] of [['bankaccount-list-item-PYENNju_Z', 'bankaccount-list-item-*'], ['bankaccount-list-item-qLszt9ups', 'bankaccount-list-item-*'],
        ['row-3f2504e0-4f89-11d3-9a0c-0305e82c3301-name', 'row-*-name'], ['user-settings-firstName-input', 'user-settings-firstName-input'], ['tab-1', 'tab-1'], ['RequestQuoteIcon', 'RequestQuoteIcon']] as const)
        assert.equal(stableId(id), stable);
    const row = (id: string, text: string, y: number, index: number) => element(index, { testId: 'account-item-' + id, text, kind: 'text', path: 'body>li:' + (index + 1), box: { x: 0, y, w: 200, h: 40 } });
    const before = record('a', [row('PYENNju_Z', '신환은행', 0, 0), row('aB3dE9xQ1', '우리은행', 50, 1)]);
    const after = record('a', [row('qLszt9ups', '신환은행', 0, 0), row('Zk81mmPq2', '우리은행', 50, 1)]);
    assert.deepEqual(compareRecords(before, after).changes, []);
    const other = compareRecords(record('a', [element(0, { testId: 'sidenav-loans' })]), record('a', [element(0, { testId: 'sidenav-home' })]));
    assert.deepEqual(other.changes.map(change => change.type).sort(), ['added', 'removed']);
});

void test('비교 제외 요소의 크기 변화는 약한 차이고, 사라지면 변경이다', () => {
    const today = (w: number) => element(0, { testId: 'today', text: null, masked: true, box: { x: 0, y: 0, w, h: 21 } });
    const result = compareRecords(record('a', [today(187.69)]), record('a', [today(180)]));
    assert.deepEqual(result.changes.map(change => [change.type, change.severity, change.note]), [['resized', 'minor', '비교 제외 영역']]);
    assert.equal(compareRecords(record('a', [today(180)]), record('a', [])).summary.changes, 1);
});
