import { test } from 'node:test';
import assert from 'node:assert/strict';
import { docGraph, folderGraph, folderOf, hexRings, MAX_ZOOM, panBy, related, ringsFor, seed, tick, visit, zoomAt } from './graph.ts';
import type { NoteSummary } from './api';
import { roleOf } from '@control-tower/shared/safe-room/links.ts';

const note = (path: string, links: string[] = []): NoteSummary => ({ classification: { category: 'other', manual: false, why: [] }, path, kind: path.startsWith('docs/legacy/') ? 'tc' : 'ct', role: roleOf(path), title: path, tags: [], links, mtime: 0, readOnly: false, movable: false });
const notes = [
  note('README.md', ['docs/ai/handoff.md']),
  note('docs/ai/handoff.md', ['docs/ai/tasks/REQ-0001/README.md', 'docs/ai/decisions.md']),
  note('docs/ai/decisions.md', ['docs/ai/tasks/REQ-0001/README.md']),
  note('docs/ai/tasks/REQ-0001/README.md', ['docs/ai/decisions.md']),
  note('docs/ai/tasks/REQ-0001/sessions/s1.md', ['docs/ai/tasks/REQ-0001/README.md']),
  note('docs/legacy/tc-to-json/README.md'),
];

test('sessions fold into their task folder', () => {
  assert.equal(folderOf('docs/ai/tasks/REQ-0001/sessions/s1.md'), 'docs/ai/tasks/REQ-0001');
  assert.equal(folderOf('README.md'), '');
});

test('folder graph counts notes and links between folders in both directions', () => {
  const g = folderGraph(notes);
  assert.deepEqual(g.nodes.map(n => [n.id, n.weight]), [['', 1], ['docs/ai', 2], ['docs/ai/tasks/REQ-0001', 2], ['docs/legacy/tc-to-json', 1]]);
  const w = Object.fromEntries(g.edges.map(e => [[e.source, e.target].sort().join(' | '), e.weight]));
  assert.deepEqual(w, { ' | docs/ai': 1, 'docs/ai | docs/ai/tasks/REQ-0001': 3 });
});

test('doc graph keeps links inside the folder and lists linked notes elsewhere by folder', () => {
  const g = docGraph(notes, 'docs/ai');
  assert.deepEqual(g.nodes.map(n => n.id), ['docs/ai/decisions.md', 'docs/ai/handoff.md']);
  assert.deepEqual(g.edges.map(e => [e.source, e.target].sort()), [['docs/ai/decisions.md', 'docs/ai/handoff.md']]);
  assert.deepEqual(g.outside.map(o => [o.folder, o.notes.map(n => n.path)]), [['', ['README.md']], ['docs/ai/tasks/REQ-0001', ['docs/ai/tasks/REQ-0001/README.md']]]);
});

test('layout settles inside the box and keeps known positions', () => {
  const g = folderGraph(notes);
  const points = seed(g.nodes.map(n => n.id), new Map(), 340, 300);
  for (let alpha = 1; alpha > 0.02; alpha *= 0.96) tick(points, g.edges, 340, 300, alpha);
  for (const p of points.values()) assert.ok(p.x >= 18 && p.x <= 322 && p.y >= 18 && p.y <= 282 && Number.isFinite(p.x));
  const again = seed(['docs/ai', 'new'], points, 340, 300);
  assert.equal(again.get('docs/ai')!.x, points.get('docs/ai')!.x);
});

test('zoom keeps the point under the cursor, stays inside the graph and within 1x..6x', () => {
  const full = { x: 0, y: 0, w: 340, h: 300 };
  const z = zoomAt(full, 0.25, 0.5, 2, 340, 300);
  assert.deepEqual(z, { x: 42.5, y: 75, w: 170, h: 150 });
  assert.equal(z.x + 0.25 * z.w, 0 + 0.25 * 340); // same graph point under the cursor
  assert.deepEqual(zoomAt(z, 0.5, 0.5, 0.1, 340, 300), full);
  assert.equal(zoomAt(full, 0.5, 0.5, 100, 340, 300).w, 340 / MAX_ZOOM);
  assert.deepEqual(panBy(z, 1, 1, 340, 300), { x: 0, y: 0, w: 170, h: 150 });
  assert.deepEqual(panBy(z, -5, -5, 340, 300), { x: 170, y: 150, w: 170, h: 150 });
});
test('hover rings: a hexagon of 6 from 12 o\'clock clockwise, then 12 on the next ring', () => {
  const r = (n: number) => Math.round(n * 1000) / 1000;
  const spots = hexRings(0, 0, 8, 10).map(p => [r(p.x), r(p.y)]);
  assert.deepEqual(spots.slice(0, 6), [[0, -10], [8.66, -5], [8.66, 5], [0, 10], [-8.66, 5], [-8.66, -5]]);
  assert.deepEqual(spots[6], [0, -20], 'ring 2 starts at 12 o\'clock too');
  assert.deepEqual(spots[7], [8.66, -15], 'then the middle of its first side');
  for (let i = 0; i < 6; i++) { // neighbouring corners of ring 1 are one spacing apart: a regular hexagon
    const [a, b] = [spots[i]!, spots[(i + 1) % 6]!];
    assert.ok(Math.abs(Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) - 10) < 0.01);
  }
  assert.deepEqual([0, 1, 6, 7, 18, 19, 36].map(ringsFor), [0, 1, 1, 2, 2, 3, 3]);
});
test('related notes are scored by reasons, links both ways and shared tags, strongest first', () => {
  const tagged = (path: string, links: string[], tags: string[]) => ({ ...note(path, links), tags });
  const end = (path: string) => ({ path, anchor: '', quote: '', state: 'ok' as const });
  const rows = related('a.md', [tagged('a.md', ['b.md'], ['x', 'y']), tagged('b.md', ['a.md'], []), tagged('c.md', [], ['x', 'y']), tagged('d.md', [], [])],
    [{ reason: '', anchor: '', date: '', from: end('c.md'), to: end('a.md') }]);
  assert.deepEqual(rows.map(r => [r.path, r.score]), [['c.md', 6], ['b.md', 4]]);
});

test('the trail goes back and forward like a browser history', () => {
  let trail = visit(visit(visit({ list: [], at: -1 }, 'a'), 'b'), 'b');
  assert.deepEqual(trail, { list: ['a', 'b'], at: 1 });
  trail = visit({ ...trail, at: 0 }, 'c');
  assert.deepEqual(trail, { list: ['a', 'c'], at: 1 });
});
