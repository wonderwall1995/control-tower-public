import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDocument } from '../core/index.ts';
import { estimateTextWidth, recordToDocument } from '../compare/index.ts';
import { baseStyle, element, record } from './qa-helpers.ts';

const codes = (result: ReturnType<typeof recordToDocument>, index: number) => result.losses.filter(l => l.element === index).map(l => l.code).sort();

void test('Text is placed in its content box with transforms, and losses explain approximations', () => {
    const style = { ...baseStyle, color: 'rgba(17, 17, 17, 0.5)', fontFamily: 'Pretendard, sans-serif', fontSize: '20px', lineHeight: '30px', textAlign: 'center', textTransform: 'uppercase', padding: '10px 20px 10px 20px', borderWidth: '1px 1px 1px 1px', borderStyle: 'solid solid solid solid', backgroundColor: 'rgb(255, 255, 255)' };
    const result = recordToDocument(record('t', [element(0, { kind: 'text', tag: 'p', text: 'frame', box: { x: 10, y: 20, w: 200, h: 52 }, style })]));
    validateDocument(result.document);
    const nodes = result.document.pages[0]!.nodes;
    assert.deepEqual(nodes.map(n => n.kind), ['rectangle', 'text']);
    const [box, text] = nodes as [typeof nodes[0], typeof nodes[0]];
    assert.deepEqual([box.x, box.y, box.width, box.height, box.fill, box.stroke, box.strokeWidth], [10, 20, 200, 52, '#ffffff', '#111111', 1]);
    assert.equal(text.text, 'FRAME');
    assert.equal(text.x, 31); // 10 + 패딩 20 + 테두리 1
    assert.equal(text.y, 20 + 10 + 1 + (30 - 20) / 2 - 20 * 0.12);
    assert.deepEqual([text.fontFamily, text.fontSize, text.lineHeight, text.opacity, text.fill], ['Pretendard', 20, 1.5, 0.5, '#111111']);
    assert.deepEqual(codes(result, 0), ['alpha-color', 'font-fallback', 'text-align']);
    assert.deepEqual(result.trace.map(t => [t.element, t.part]), [[0, 'box'], [0, 'text']]);
    assert.match(text.notes, /^t#0 kind=text box=10,20,200,52 loss=alpha-color,font-fallback,text-align body>div:1$/);
});

void test('Transparent borders are not drawn, borderless boxes take the color behind, mixed borders and shadows are recorded', () => {
    const parent = element(0, { box: { x: 0, y: 0, w: 400, h: 400 }, style: { ...baseStyle, backgroundColor: 'rgb(238, 236, 232)' } });
    const ghost = element(1, { parent: 0, box: { x: 10, y: 10, w: 40, h: 40 }, style: { ...baseStyle, borderWidth: '1px 1px 1px 1px', borderStyle: 'solid solid solid solid', borderColor: 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0) rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)', boxShadow: 'rgba(0, 0, 0, 0.2) 0px 4px 12px 0px' } });
    const mixed = element(2, { parent: 0, box: { x: 60, y: 10, w: 40, h: 40 }, style: { ...baseStyle, backgroundColor: 'rgb(1, 2, 3)', borderWidth: '0px 0px 1px 0px', borderStyle: 'none none solid none', borderColor: 'rgb(9, 9, 9) rgb(9, 9, 9) rgb(9, 9, 9) rgb(9, 9, 9)', borderRadius: '4px 4px 0px 0px', boxShadow: 'rgba(0, 0, 0, 0.1) 0px 1px 2px 0px, rgba(0, 0, 0, 0.1) 0px 8px 16px 0px' } });
    const result = recordToDocument(record('b', [parent, ghost, mixed]));
    const [, g, m] = result.document.pages[0]!.nodes;
    assert.deepEqual([g!.fill, g!.strokeWidth, g!.shadow.enabled, g!.shadow.blur, g!.shadow.opacity], ['#eeece8', 0, true, 12, 0.2]);
    assert.deepEqual(codes(result, 1), ['transparent-fill']);
    assert.deepEqual([m!.fill, m!.stroke, m!.strokeWidth, m!.radius], ['#010203', '#090909', 1, 4]);
    assert.deepEqual(codes(result, 2), ['border-mixed', 'radius-mixed', 'shadow-approx']);
});

void test('Clipped elements are cropped or dropped; media become placeholders; patterned backgrounds keep their color', () => {
    const elements = [
        element(0, { box: { x: -500, y: -500, w: 2000, h: 2000 }, clip: { x: 100, y: 100, w: 300, h: 300 }, style: { ...baseStyle, backgroundColor: 'rgb(200, 0, 0)' } }),
        element(1, { box: { x: 600, y: 600, w: 50, h: 50 }, clip: { x: 100, y: 100, w: 300, h: 300 }, style: { ...baseStyle, backgroundColor: 'rgb(0, 200, 0)' } }),
        element(2, { tag: 'img', kind: 'image', box: { x: 0, y: 500, w: 80, h: 60 } }),
        element(3, { kind: 'image', box: { x: 100, y: 500, w: 80, h: 60 }, style: { ...baseStyle, backgroundImage: 'radial-gradient(red 1px, transparent 1px)', backgroundColor: 'rgb(238, 236, 232)' } }),
        element(4, { tag: 'svg', kind: 'vector', box: { x: 200, y: 500, w: 24, h: 24 }, style: { ...baseStyle, color: 'rgb(37, 41, 50)' } }),
        element(5, { masked: true, text: null, kind: 'text', box: { x: 300, y: 500, w: 80, h: 20 } }),
    ];
    const result = recordToDocument(record('c', elements, { width: 800, height: 700 }));
    const byElement = new Map(result.trace.map(t => [t.element, result.document.pages[0]!.nodes.find(n => n.id === t.nodeId)!]));
    assert.deepEqual([byElement.get(0)!.x, byElement.get(0)!.y, byElement.get(0)!.width, byElement.get(0)!.height], [100, 100, 300, 300]);
    assert.equal(byElement.has(1), false);
    assert.deepEqual(codes(result, 1), ['clipped-out']);
    assert.deepEqual([byElement.get(2)!.fill, codes(result, 2)], ['#d9d9d9', ['image-placeholder']]);
    assert.deepEqual([byElement.get(3)!.fill, codes(result, 3)], ['#eeece8', ['background-image']]);
    assert.deepEqual([byElement.get(4)!.stroke, byElement.get(4)!.strokeWidth, codes(result, 4)], ['#252932', 1, ['vector-placeholder']]);
    assert.deepEqual([byElement.get(5)!.fill, byElement.get(5)!.text, codes(result, 5)], ['#f0abfc', '', ['masked']]);
});

void test('Top layer dialogs are drawn last over their backdrop, and the node budget keeps visible elements first', () => {
    const elements = [
        element(0, { box: { x: 0, y: 0, w: 800, h: 600 }, style: { ...baseStyle, backgroundColor: 'rgb(246, 245, 243)' } }),
        element(1, { parent: 0, role: 'dialog', tag: 'dialog', testId: 'dlg', box: { x: 200, y: 100, w: 400, h: 300 }, style: { ...baseStyle, backgroundColor: 'rgb(255, 255, 255)' }, topLayer: { backdrop: 'rgba(41, 43, 51, 0.3)' } }),
        element(2, { parent: 1, kind: 'text', text: '저장', box: { x: 220, y: 120, w: 100, h: 24 } }),
        element(3, { parent: 0, box: { x: 0, y: 500, w: 800, h: 100 }, style: { ...baseStyle, backgroundColor: 'rgb(0, 0, 0)' } }),
    ];
    const result = recordToDocument(record('d', elements, { width: 800, height: 600 }));
    assert.deepEqual(result.document.pages[0]!.nodes.map(n => n.name.split(' · ')[0]), ['상자', '상자', '배경막', '상자', '글자']);
    const backdrop = result.document.pages[0]!.nodes[2]!;
    assert.deepEqual([backdrop.fill, backdrop.opacity, backdrop.width, backdrop.height], ['#292b33', 0.3, 800, 600]);

    const many = Array.from({ length: 8 }, (_, i) => element(i, { box: { x: 0, y: i * 10, w: 10, h: 10 }, visibleRatio: i < 4 ? null : 1, style: { ...baseStyle, backgroundColor: 'rgb(0, 0, 0)' } }));
    const limited = recordToDocument(record('n', many), { maxNodes: 4 });
    assert.deepEqual(limited.trace.map(t => t.element), [4, 5, 6, 7]);
    assert.deepEqual(limited.losses.map(l => [l.element, l.code]), [[0, 'node-limit'], [1, 'node-limit'], [2, 'node-limit'], [3, 'node-limit']]);
    assert.equal(limited.summary.skipped, 4);
});

void test('Text width is estimated per script and overflowing single lines are recorded', () => {
    assert.equal(estimateTextWidth('ab', 10, 0, false), 11);
    assert.equal(estimateTextWidth('ab', 10, 1, true), 14);
    assert.equal(estimateTextWidth('가나', 10, 0, false), 20);
    const result = recordToDocument(record('o', [element(0, { kind: 'text', text: 'x'.repeat(100), box: { x: 0, y: 0, w: 200, h: 24 }, style: { ...baseStyle, fontFamily: 'monospace', fontSize: '12px', lineHeight: '18px' } })]));
    assert.deepEqual(codes(result, 0), ['text-overflow']);
});

void test('Native controls are approximated: color inputs draw their swatch, others an outline, both recorded', () => {
    const elements = [
        element(0, { tag: 'input', kind: 'control', role: 'textbox', text: '', control: { type: 'color', color: '#D65A31' }, box: { x: 0, y: 0, w: 120, h: 36 }, style: { ...baseStyle, backgroundColor: 'rgb(252, 251, 250)' } }),
        element(1, { tag: 'input', kind: 'control', role: 'checkbox', text: '', control: { type: 'checkbox' }, box: { x: 0, y: 50, w: 16, h: 16 } }),
    ];
    const result = recordToDocument(record('k', elements));
    const nodes = result.document.pages[0]!.nodes;
    const swatch = nodes.find(n => n.name.startsWith('입력 모양') && n.fill === '#d65a31')!;
    assert.deepEqual([swatch.x, swatch.y, swatch.width, swatch.height], [6, 6, 108, 24]);
    const box = nodes.find(n => n.name.startsWith('입력 모양') && n.notes.startsWith('k#1'))!;
    assert.deepEqual([box.strokeWidth, box.stroke], [1, '#111111']);
    assert.deepEqual(result.losses.map(l => [l.element, l.code, l.detail]), [[0, 'control-appearance', 'color'], [1, 'control-appearance', 'checkbox']]);
});

void test('Converted documents carry no design tokens, so palette checks stay off', () => {
    const result = recordToDocument(record('z', [element(0)]));
    assert.deepEqual(result.document.tokens, { colors: [], spacing: [], radii: [] });
});
