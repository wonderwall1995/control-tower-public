import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FactoryStatus } from '@control-tower/shared/api-factory/queue.ts';
import { health } from './health.ts';

const ok: FactoryStatus = { github: true, ingest: true, targets: ['me/a'], missingTargets: [], invalidTargets: [], brokenItems: [], recordsDb: true,
  counts: { queued: 0, running: 0, ready: 0, failed: 0 }, lastReceivedAt: null };

test('health reads the current status', () => {
  assert.deepEqual(health(ok, null), ['ok', '작동 중']);
  assert.deepEqual(health({ ...ok, ingest: false, targets: [] }, null), ['ok', '작동 중']);
  assert.equal(health({ ...ok, github: false }, null)[1], 'GitHub 토큰 필요');
  assert.equal(health({ ...ok, brokenItems: ['x.json'] }, null)[0], 'warn');
  assert.equal(health({ ...ok, invalidTargets: ['me/b'] }, null)[0], 'warn');
  assert.equal(health(null, 'down')[0], 'down');
});

// Codex REQ-0017 2nd review 5: an older server lacks the newer fields; the page must not throw.
test('health survives an older server response', () => {
  const old = { ingest: true, targets: ['me/a'], recordsDb: true, counts: { queued: 0, running: 0, ready: 0, failed: 0 }, lastReceivedAt: null } as unknown as FactoryStatus;
  assert.deepEqual(health(old, null), ['warn', '서버가 이전 버전: 다시 시작하세요']);
  assert.equal(health({} as FactoryStatus, null)[0], 'warn');
});
