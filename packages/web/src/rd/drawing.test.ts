import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, parseDocument, serializeDocument } from '@wonderwall1995/control-tower-rd/core';
import { createAddonNode, createFreehandNode, createLineNode, marqueeSelection, SHAPE_ADDONS, simplify, smoothPoints, snapAngle } from './drawing.ts';
void test('Freehand trails simplify, smooth and keep pencil/brush styles', () => {
    const trail = Array.from({ length: 200 }, (_, index) => ({ x: index, y: Math.sin(index / 20) * 30 + 100 }));
    const pencil = createFreehandNode(trail, 'pencil')!, brush = createFreehandNode(trail, 'brush')!;
    assert.ok(pencil.path!.points.length < 40 && pencil.path!.points.length >= 3);
    assert.equal(pencil.path!.closed, false);
    assert.deepEqual([pencil.name, pencil.strokeWidth, brush.name, brush.strokeWidth], ['연필', 2, '브러시', 12]);
    const doc = createDocument();
    doc.pages[0]!.nodes.push(pencil, brush);
    assert.deepEqual(parseDocument(serializeDocument(doc)), doc);
    assert.equal(createFreehandNode([{ x: 5, y: 5 }, { x: 5, y: 5 }], 'pencil'), null);
    const straight = createFreehandNode(trail, 'pencil', true)!;
    assert.equal(straight.path!.points.length, 2);
});
void test('Simplify keeps corners and endpoints; smoothing handles follow neighbours', () => {
    assert.deepEqual(simplify([{ x: 0, y: 0 }, { x: 5, y: 0.2 }, { x: 10, y: 0 }, { x: 10, y: 10 }], 1), [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]);
    const [first, middle] = smoothPoints([{ x: 0, y: 0 }, { x: 6, y: 6 }, { x: 12, y: 0 }]);
    assert.deepEqual(first, { x: 0, y: 0, inX: -1, inY: -1, outX: 1, outY: 1 });
    assert.deepEqual(middle, { x: 6, y: 6, inX: 4, inY: 6, outX: 8, outY: 6 });
    const snapped = snapAngle({ x: 0, y: 0 }, { x: 10, y: 1 });
    assert.ok(Math.abs(snapped.y) < 1e-9);
});
void test('Line and add-on shapes are valid paths filling their boxes', () => {
    const line = createLineNode({ x: 10, y: 10 }, { x: 110, y: 60 });
    assert.deepEqual([line.x, line.y, line.width, line.height, line.name], [10, 10, 100, 50, '선']);
    const doc = createDocument();
    for (const addon of SHAPE_ADDONS) {
        const node = createAddonNode(addon, 20, 30, 120, 90);
        assert.equal(node.path!.closed, true);
        for (const point of node.path!.points)
            assert.ok(point.x >= 0 && point.x <= 120 && point.y >= 0 && point.y <= 90, addon.id);
        doc.pages[0]!.nodes.push(node);
    }
    assert.equal(parseDocument(serializeDocument(doc)).pages[0]!.nodes.length, SHAPE_ADDONS.length);
    assert.equal(new Set(SHAPE_ADDONS.map(addon => addon.id)).size, SHAPE_ADDONS.length);
});
void test('Marquee selects every object whose rotated box touches the range', () => {
    const doc = createDocument();
    const a = { ...createLineNode({ x: 0, y: 0 }, { x: 50, y: 50 }), id: 'n-a' };
    const b = { ...createLineNode({ x: 200, y: 200 }, { x: 260, y: 260 }), id: 'n-b' };
    const c = { ...createAddonNode(SHAPE_ADDONS[0]!, 100, 0, 20, 100), id: 'n-c', rotation: 90 };
    doc.pages[0]!.nodes.push(a, b, c);
    assert.deepEqual(marqueeSelection([a, b, c], { x: 40, y: 40 }, { x: 70, y: 70 }), ['n-a', 'n-c']);
    assert.deepEqual(marqueeSelection([a, b, c], { x: 300, y: 300 }, { x: 250, y: 250 }), ['n-b']);
});
