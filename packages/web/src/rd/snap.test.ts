import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guidesFor, snapMove, snapResize } from './snap.ts';
const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
void test('Moving snaps edges and centers to nearby objects within the threshold only', () => {
    const target = box(200, 0, 100, 50);
    const edge = snapMove(box(0, 10, 100, 50), [target], 97, -8, 6);
    assert.deepEqual([edge.dx, edge.dy], [100, -10]);
    assert.ok(edge.guides.some(guide => guide.type === 'align' && guide.axis === 'x' && guide.at === 200));
    assert.ok(edge.guides.some(guide => guide.type === 'align' && guide.axis === 'y' && guide.at === 0));
    const center = snapMove(box(0, 100, 40, 40), [target], 228, 0, 6);
    assert.equal(center.dx, 230);
    const far = snapMove(box(0, 100, 100, 50), [target], 90, 0, 6);
    assert.deepEqual([far.dx, far.guides.filter(guide => guide.axis === 'x').length], [90, 0]);
});
void test('Equal spacing: centered between two objects and continuing a row', () => {
    const a = box(0, 0, 100, 50), b = box(300, 0, 100, 50);
    const between = snapMove(box(0, 0, 100, 50), [a, b], 147, 0, 6);
    assert.equal(between.dx, 150);
    assert.deepEqual(between.guides.filter(guide => guide.type === 'gap').map(guide => guide.type === 'gap' && guide.size), [50, 50]);
    const c = box(150, 0, 100, 50);
    const row = snapMove(box(0, 0, 100, 50), [a, c], 296, 0, 6);
    assert.equal(row.dx, 300);
    assert.deepEqual(row.guides.filter(guide => guide.type === 'gap').map(guide => guide.type === 'gap' && guide.size).sort(), [50, 50]);
    assert.deepEqual(guidesFor(box(500, 0, 100, 50), [a, c]).filter(guide => guide.type === 'gap'), []);
});
void test('Resizing snaps only the dragged edges', () => {
    const snap = snapResize(box(0, 0, 100, 100), 'se', 97, 3, [box(200, 0, 50, 50)], 6);
    assert.deepEqual([snap.dx, snap.dy], [100, 3]);
    const west = snapResize(box(100, 0, 100, 100), 'nw', -4, 0, [box(0, 300, 98, 10)], 6);
    assert.equal(west.dx, -2);
});
