import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runKind } from './runs.ts';

test('TC runs: writes with ids folded, not POST reads', () => {
  assert.equal(runKind('PUT', '/sources/2/tcs/TC-0012'), 'PUT /sources/:id/tcs/:id');
  assert.equal(runKind('POST', '/rules/preview'), null);
  assert.equal(runKind('POST', '/rules/classify'), null);
  assert.equal(runKind('GET', '/sources'), null);
});
