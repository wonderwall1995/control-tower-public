import test from 'node:test';
import assert from 'node:assert/strict';
import { createNode } from '@wonderwall1995/control-tower-rd/core';
import { numberedNode } from './naming.ts';

void test('automatic names fill available numbers while preserving custom names and independent drawing kinds', () => {
    const pencil = { ...createNode('path'), name: '연필' };
    const first = numberedNode(pencil, []);
    const second = numberedNode(pencil, [first]);
    assert.equal(first.name, '연필 1');
    assert.equal(second.name, '연필 2');
    const custom = { ...second, name: '연필ABCDEFGH' };
    const next = numberedNode(pencil, [first, custom]);
    assert.equal(next.name, '연필 2');
    assert.equal(numberedNode(pencil, [first, custom, next]).name, '연필 3');
    assert.equal(custom.name, '연필ABCDEFGH');
    assert.equal(numberedNode({ ...pencil, name: '브러시' }, [first, next]).name, '브러시 1');
    assert.equal(numberedNode(createNode('rectangle'), [first, next]).name, '사각형 1');
    assert.equal(numberedNode(pencil, [{ ...first, name: '연필 999999999999999999999' }]).name, '연필 1');
});
