import assert from 'node:assert/strict';
import test from 'node:test';
import { pullDone, pullFailed } from './branchPullMessage.ts';

test('Pull 토스트 문구(DEC-0081)', () => {
  const commit = 'a'.repeat(40);
  assert.equal(pullDone('me/app', 'main', commit), 'Pull 완료 · app · main · aaaaaaaa');
  assert.equal(pullDone('me/app', 'main', commit, commit), 'Pull 완료 · app · main · aaaaaaaa (변경 없음)');
  assert.equal(pullDone('me/app', 'PR #3', '새 활동 2개'), 'Pull 완료 · app · PR #3 · 새 활동 2개');
  assert.equal(pullFailed('me/app', 'main', '권한 없음', commit), 'Pull 실패 · app · main · aaaaaaaa 이후를 받지 못함 · 권한 없음');
});
