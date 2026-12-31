import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runKind } from './runs.ts';

test('Safe-room runs: note saves and Git sync steps, not reads', () => {
  assert.equal(runKind('GET', '/note'), null);
  assert.equal(runKind('PUT', '/note'), '메모 저장');
  assert.equal(runKind('POST', '/sync/commit'), '커밋');
  assert.deepEqual(['/reason', '/rename', '/delete'].map(r => runKind('POST', r)), ['연결 이유', '메모 이름 바꾸기', '메모 삭제']);
  assert.equal(runKind('POST', '/context'), null);
});
