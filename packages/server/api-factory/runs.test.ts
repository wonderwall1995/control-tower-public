import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runKind } from './runs.ts';

test('API Factory runs: change signals and queue runs', () => {
  assert.equal(runKind('POST', '/queue/0123456789abcdef01234567/run'), '대기열 실행');
  assert.equal(runKind('POST', '/events'), '변경 신호 수신');
  assert.equal(runKind('POST', '/pulls/run'), '대기열 실행');
  assert.equal(runKind('GET', '/queue'), null);
  assert.equal(runKind('POST', '/queue/not-an-id/run'), null);
});
