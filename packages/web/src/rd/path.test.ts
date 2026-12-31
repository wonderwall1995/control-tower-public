import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, createNode, createPathNode, exportSpecification, parseDocument, pathToSvg, renderPageSvg, serializeDocument } from '@wonderwall1995/control-tower-rd/core';
import { decodeObjects, encodeObjects, patchNode, resizeNode } from './objectActions.ts';
const anchor = (x: number, y: number) => ({ x, y, inX: x, inY: y, outX: x, outY: y });
void test('Path nodes keep exact anchors and handles through source roundtrip', () => {
    const doc = createDocument();
    const node = createPathNode([anchor(100, 200), { x: 300, y: 200, inX: 250, inY: 150, outX: 350, outY: 250 }, anchor(300, 400)], false);
    // 상자는 실제 곡선의 극값(y 177.78, x 322.22) 기준이며 핸들(250,150)은 상자 밖에 남는다.
    assert.deepEqual([node.x, node.y, node.width, node.height], [100, 177.78, 222.22, 222.22]);
    assert.deepEqual(node.path?.points[1], { x: 200, y: 22.22, inX: 150, inY: -27.78, outX: 250, outY: 72.22 });
    doc.pages[0]!.nodes.push(node);
    assert.deepEqual(parseDocument(serializeDocument(doc)), doc);
    assert.equal(pathToSvg(node.path), 'M 0 22.22 C 0 22.22 150 -27.78 200 22.22 C 250 72.22 200 222.22 200 222.22');
});
void test('Existing documents without paths stay valid and unchanged', () => {
    const doc = createDocument();
    doc.pages[0]!.nodes.push(createNode('rectangle'));
    const source = serializeDocument(doc);
    assert.ok(!source.includes('"path"'));
    assert.equal(serializeDocument(parseDocument(source)), source);
});
void test('Reject malformed path data', () => {
    for (const mutate of [
        (node: Record<string, unknown>) => { delete node.path; },
        (node: Record<string, unknown>) => { node.path = { closed: false, points: [anchor(0, 0)] }; },
        (node: Record<string, unknown>) => { node.path = { closed: 'yes', points: [anchor(0, 0), anchor(1, 1)] }; },
        (node: Record<string, unknown>) => { node.path = { closed: false, points: [anchor(0, 0), { ...anchor(1, 1), outX: Infinity }] }; },
        (node: Record<string, unknown>) => { node.path = { closed: false, points: Array.from({ length: 1001 }, (_, index) => anchor(index, 0)) }; },
        (node: Record<string, unknown>) => { node.kind = 'rectangle'; },
    ]) {
        const doc = createDocument();
        const node = createPathNode([anchor(0, 0), anchor(10, 10)], false) as unknown as Record<string, unknown>;
        mutate(node);
        doc.pages[0]!.nodes.push(node as never);
        assert.throws(() => parseDocument(JSON.stringify(doc)));
    }
});
void test('Open paths render without fill, closed paths fill and close; spec lists path data', () => {
    const doc = createDocument();
    const open = createPathNode([anchor(10, 10), anchor(110, 10)], false);
    const closed = { ...createPathNode([anchor(10, 50), anchor(110, 50), anchor(60, 120)], true), fill: '#123456' };
    doc.pages[0]!.nodes.push(open, closed);
    const svg = renderPageSvg(doc, doc.pages[0]!.id);
    assert.ok(svg.includes('<path d="M 0 0 C 0 0 100 0 100 0" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'));
    assert.ok(/<path d="[^"]+ Z" stroke-linecap="round" stroke-linejoin="round"\/>/u.test(svg));
    assert.equal(open.height, 1);
    const spec = exportSpecification(doc);
    for (const expected of ['열림 (채우기 없음) / 점 2개', '닫힘 / 점 3개', 'SVG 경로 (객체 로컬 px): `M 0 0'])
        assert.ok(spec.includes(expected), expected);
});
void test('Resizing a path scales anchors and handles with the box', () => {
    const node = createPathNode([anchor(0, 0), { x: 100, y: 50, inX: 50, inY: 0, outX: 100, outY: 100 }], false);
    assert.deepEqual([node.width, node.height], [100, 50]);
    const next = resizeNode(node, 'se', 100, -25, false);
    assert.deepEqual([next.width, next.height], [200, 25]);
    assert.deepEqual(next.path?.points[1], { x: 200, y: 25, inX: 100, inY: 0, outX: 200, outY: 50 });
    const panel = patchNode(node, { width: 50 });
    assert.deepEqual(panel.path?.points[1], { x: 50, y: 50, inX: 25, inY: 0, outX: 50, outY: 100 });
    assert.deepEqual(patchNode(node, { name: '곡선' }).path, node.path);
});
void test('Straight and closed paths use exact curve bounds', () => {
    const line = createPathNode([anchor(10, 20), anchor(110, 20)], false);
    assert.deepEqual([line.x, line.y, line.width, line.height], [10, 20, 100, 1]);
    const triangle = createPathNode([anchor(0, 0), anchor(100, 0), anchor(50, 80)], true);
    assert.deepEqual([triangle.width, triangle.height], [100, 80]);
});
void test('Path objects survive the object clipboard', () => {
    const node = createPathNode([anchor(0, 0), anchor(30, 40)], true);
    assert.deepEqual(decodeObjects(encodeObjects([node], 'copy'))?.nodes, [node]);
});
void test('Editor-only hit area for paths covers the whole drawn box and the stroke, never the exported SVG', () => {
    const doc = createDocument();
    const line = { ...createPathNode([anchor(0, 0), anchor(100, 60), anchor(10, 80)], false), strokeWidth: 3 };
    doc.pages[0]!.nodes.push(line);
    const editor = renderPageSvg(doc, doc.pages[0]!.id, true), exported = renderPageSvg(doc, doc.pages[0]!.id);
    assert.ok(editor.includes('<rect width="' + line.width + '" height="' + line.height + '" fill="transparent" stroke="none" pointer-events="all"/>'));
    assert.ok(editor.includes('stroke="transparent" stroke-width="13"') && editor.includes('pointer-events="stroke"'));
    assert.ok(!exported.includes('pointer-events') && !exported.includes('transparent'));
});
