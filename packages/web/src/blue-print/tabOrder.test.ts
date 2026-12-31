import test from 'node:test';
import assert from 'node:assert/strict';
import { moveTab } from './tabOrder.ts';

test('a dragged tab lands after the target going right and before it going left', () => {
  assert.deepEqual(moveTab(['a', 'b', 'c'], 'a', 'c'), ['b', 'c', 'a']);
  assert.deepEqual(moveTab(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b']);
  assert.deepEqual(moveTab(['a', 'b'], 'x', 'a'), ['a', 'b']);
});
