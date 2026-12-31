import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundFrame, boundView, zoomAt } from './workspace.ts';
const world = { width: 8192, height: 8192 };
void test('Zoom clamps and preserves pointer anchor before world limits', () => {
    const view = { zoom: 0.65, x: -368, y: -368 };
    const size = { width: 900, height: 700 };
    const anchor = { x: 350, y: 300 };
    const next = zoomAt(view, 0.70, anchor, size, world);
    assert.equal(next.zoom, 0.7);
    assert.ok(Math.abs((anchor.x - view.x) / view.zoom - (anchor.x - next.x) / next.zoom) < 0.00001);
    assert.equal(zoomAt(view, -1, anchor, size, world).zoom, 0.1);
    assert.equal(zoomAt(view, 100, anchor, size, world).zoom, 2);
});
void test('Workspace camera and frame positions remain finite', () => {
    const frame = { width: 1280, height: 800 };
    assert.deepEqual(boundFrame({ x: -50000, y: 50000 }, frame, world), { x: 0, y: world.height - frame.height });
    assert.deepEqual(boundFrame({ x: 50000, y: -50000 }, frame, world), { x: world.width - frame.width, y: 40 });
    const size = { width: 900, height: 700 };
    assert.deepEqual(boundView({ zoom: 1, x: 50000, y: -50000 }, size, world), { zoom: 1, x: 48, y: 700 - world.height - 48 });
});
void test('A hidden tab (0 size) keeps the view (REQ-0021)', () => {
    const view = { zoom: 0.65, x: -1200, y: -900 };
    assert.deepEqual(boundView(view, { width: 0, height: 0 }, { width: 8000, height: 6000 }), view);
});
