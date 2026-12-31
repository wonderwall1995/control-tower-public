import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, createNode, createPathNode } from '@wonderwall1995/control-tower-rd/core';
import { deepPick, hitNodes, hitsNode, paintOrder } from './hit.ts';
const anchor = (x: number, y: number) => ({ x, y, inX: x, inY: y, outX: x, outY: y });
void test('Outline band: inside, near the edge and far away; rotation and ellipse shape count', () => {
    const box = { ...createNode('rectangle'), x: 0, y: 0, width: 100, height: 50 };
    assert.ok(hitsNode(box, { x: 50, y: 25 }, 6));
    assert.ok(hitsNode(box, { x: 105, y: 25 }, 6));
    assert.ok(!hitsNode(box, { x: 110, y: 25 }, 6));
    assert.ok(hitsNode({ ...box, rotation: 90 }, { x: 50, y: -20 }, 6));
    const ellipse = { ...createNode('ellipse'), x: 0, y: 0, width: 100, height: 100 };
    assert.ok(!hitsNode(ellipse, { x: 2, y: 2 }, 6));
    assert.ok(hitsNode(ellipse, { x: 102, y: 50 }, 6));
});
void test('Paths are picked anywhere in their drawn box, gaps between strokes included', () => {
    const spiral = { ...createPathNode([anchor(0, 0), anchor(996.93, 0), anchor(996.93, 590.94), anchor(100, 590.94), anchor(100, 100), anchor(800, 100), anchor(800, 450)], false), strokeWidth: 2 };
    assert.deepEqual([spiral.width, spiral.height], [996.93, 590.94]);
    for (const point of [{ x: 450, y: 300 }, { x: 50, y: 50 }, { x: 900, y: 520 }, { x: -5, y: 300 }])
        assert.ok(hitsNode(spiral, { x: spiral.x + point.x, y: spiral.y + point.y }, 6), JSON.stringify(point));
    assert.ok(!hitsNode(spiral, { x: spiral.x - 10, y: spiral.y + 300 }, 6));
    const line = { ...createPathNode([anchor(0, 0), anchor(200, 0)], false), x: 0, y: 0, strokeWidth: 2 };
    assert.ok(hitsNode(line, { x: 100, y: 6 }, 6));
    assert.ok(!hitsNode(line, { x: 100, y: 12 }, 6));
});
void test('Hits run bottom to top in paint order, respect frame clipping, and Ctrl steps upward', () => {
    const doc = createDocument(), page = doc.pages[0]!, frame = page.frames[0]!;
    const loose = { ...createNode('rectangle'), id: 'n-loose', x: frame.x + 10, y: frame.y + 10 };
    const low = { ...createNode('rectangle'), id: 'n-low', x: 0, y: 0, frameId: frame.id };
    const high = { ...createNode('ellipse'), id: 'n-high', x: 20, y: 20, frameId: frame.id };
    const spill = { ...createNode('rectangle'), id: 'n-spill', x: -100, y: 0, frameId: frame.id };
    page.nodes.push(loose, low, high, spill);
    assert.deepEqual(paintOrder(page).map(node => node.id), ['n-low', 'n-high', 'n-spill', 'n-loose']);
    const hits = hitNodes(page, { x: frame.x + 100, y: frame.y + 80 }, 6);
    assert.deepEqual(hits.map(node => node.id), ['n-low', 'n-high', 'n-spill', 'n-loose']);
    assert.deepEqual(hitNodes(page, { x: frame.x - 50, y: frame.y + 50 }, 6).map(node => node.id), []);
    page.frames[0]!.clip = false;
    assert.deepEqual(hitNodes(page, { x: frame.x - 50, y: frame.y + 50 }, 6).map(node => node.id), ['n-spill']);
    assert.equal(deepPick(hits, [])?.id, 'n-low');
    assert.equal(deepPick(hits, ['n-low'])?.id, 'n-high');
    assert.equal(deepPick(hits, ['n-loose'])?.id, 'n-low');
});
