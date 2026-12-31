import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNode } from '@wonderwall1995/control-tower-rd/core';
import { decodeObjects, encodeObjects, moveNodes, pasteNodes, resizeNode, toggleSelection } from './objectActions.ts';
void test('Ctrl selection toggles exactly the requested object', () => {
    assert.deepEqual(toggleSelection(['a'], 'b', true), ['a', 'b']);
    assert.deepEqual(toggleSelection(['a', 'b'], 'a', true), ['b']);
    assert.deepEqual(toggleSelection(['a', 'b'], 'c', false), ['c']);
});
void test('Every corner keeps aspect ratio and the opposite rotated corner fixed', () => {
    for (const kind of ['rectangle', 'ellipse', 'text'] as const)
        for (const corner of ['nw', 'ne', 'sw', 'se'] as const)
            for (const rotation of [0, 30, 90]) {
                const node = { ...createNode(kind), rotation };
                const sx = corner.includes('e') ? 1 : -1, sy = corner.includes('s') ? 1 : -1;
                const angle = rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
                const next = resizeNode(node, corner, cos * sx * 100 - sin * sy * 50, sin * sx * 100 + cos * sy * 50, true);
                assert.ok(Math.abs(next.width / next.height - node.width / node.height) < 0.001);
                const anchor = (n: typeof node) => ({ x: n.x + n.width / 2 - cos * sx * n.width / 2 + sin * sy * n.height / 2, y: n.y + n.height / 2 - sin * sx * n.width / 2 - cos * sy * n.height / 2 });
                assert.ok(Math.abs(anchor(node).x - anchor(next).x) < 0.02);
                assert.ok(Math.abs(anchor(node).y - anchor(next).y) < 0.02);
            }
});
void test('Clipboard preserves data and relative offsets while generating unique IDs', () => {
    const nodes = [{ ...createNode('rectangle'), x: 10, y: 20 }, { ...createNode('text'), x: 100, y: 120 }];
    const copy = decodeObjects(encodeObjects(nodes, 'copy'));
    assert.ok(copy);
    assert.deepEqual(copy.nodes, nodes);
    const pasted = pasteNodes(copy.nodes, 16);
    assert.notEqual(pasted[0]?.id, nodes[0]?.id);
    assert.equal(pasted[1]!.x - pasted[0]!.x, 90);
    assert.deepEqual(moveNodes(nodes, nodes.map(n => n.id), 5, 7).map(n => [n.x, n.y]), [[15, 27], [105, 127]]);
    assert.deepEqual(nodes.map(n => [n.x, n.y]), [[10, 20], [100, 120]]);
});
void test('Unsupported clipboard content is ignored and forged object payloads are rejected', () => {
    assert.equal(decodeObjects('ordinary text'), null);
    assert.equal(decodeObjects('{}'), null);
    assert.throws(() => decodeObjects(JSON.stringify({ format: 'rusty-design/nodes', version: 1, operation: 'copy', nodes: [{ ...createNode('text'), fill: 'url(https://example.com)' }] })));
    assert.throws(() => decodeObjects('x'.repeat(5000001)));
});
