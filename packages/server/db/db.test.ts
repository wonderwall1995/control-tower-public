// PostgreSQL stores and the run API against a real database (REQ-0023).
// Runs only with CONTROL_TOWER_TEST_DATABASE_URL (a disposable database: every test empties the tables), e.g. `pnpm db:up` then
// CONTROL_TOWER_TEST_DATABASE_URL=postgres://control_tower:control_tower_dev@127.0.0.1:54329/control_tower_test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { sql } from 'drizzle-orm';
import type { LogInput } from '@control-tower/shared/logs.ts';
import { openDatabase, type Database } from './client.ts';
import { PgLogStore } from './logs.ts';
import { RunNotFound, RunStore } from './runs.ts';
import { buildApp, type FeatureMount } from '../app.ts';
import { FileLogStore } from '../log-file-store.ts';
import { reportRun } from '../run-outcome.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

import { fresh, skip, url } from './test-database.ts';

const input = (externalId: string, patch: Partial<LogInput> = {}): LogInput => ({ project: 'sample', source: 'hook', kind: 'hook', level: 'info', event: 'push',
  message: `delivery ${externalId}`, occurredAt: '2026-12-23T00:00:00.000Z', externalId, ...patch });

test('PgLogStore keeps the file store ids, deduplicates and pages newest first with a stable cursor', { skip }, async () => {
  await fresh(async ({ db }) => {
    const store = new PgLogStore(db);
    const first = await store.append(input('a'));
    assert.equal(first.inserted, true);
    assert.equal(first.entry.id, createHash('sha256').update(JSON.stringify(['sample', 'hook', 'a'])).digest('hex'));
    assert.equal((await store.append(input('a'))).inserted, false);
    await store.append(input('b', { level: 'error', message: '100% 실패_x', context: { status: 'failed' } }));
    await store.append(input('c', { project: 'other', source: 'task', kind: 'task' }), '2026-01-01T00:00:00.000Z');
    const all = await store.query();
    assert.deepEqual([all.total, all.projects, all.sources, all.hooks], [3, ['other', 'sample'], ['hook', 'task'], 2]);
    assert.deepEqual(all.entries.map(e => e.externalId), ['b', 'a', 'c']);
    assert.equal(all.entries[2]!.receivedAt, '2026-01-01T00:00:00.000Z');
    assert.equal((await store.query({ search: '100%' })).total, 1); // % is literal, not a wildcard
    assert.equal((await store.query({ search: 'failed' })).total, 1); // context is searched too
    assert.equal((await store.query({ search: '_' })).total, 1);
    const page1 = await store.query({ limit: 2 });
    const page2 = await store.query({ limit: 2, before: page1.nextCursor! });
    assert.deepEqual([...page1.entries, ...page2.entries].map(e => e.externalId), ['b', 'a', 'c']);
    assert.equal(page2.nextCursor, null);
  });
});

test('RunStore records a run with its feature detail, events and one finish', { skip }, async () => {
  await fresh(async database => {
    const runs = new RunStore(database.db);
    const run = await runs.start('safe-room', { kind: '커밋', title: '문서 커밋', target: '/api/safe-room/sync/commit', detail: { method: 'POST' } });
    assert.deepEqual([run.feature, run.status, run.target, run.detail], ['safe-room', 'running', '/api/safe-room/sync/commit', { method: 'POST' }]);
    const [detail] = (await database.db.execute(sql`select target from safe_room.run where run_id = ${run.id}`)).rows;
    assert.equal(detail!.target, '/api/safe-room/sync/commit');
    await runs.addEvent(run.id, { level: 'info', message: '시작' });
    const done = await runs.finish(run.id, { status: 'succeeded', summary: { files: 2 } });
    assert.deepEqual([done.status, done.summary], ['succeeded', { files: 2 }]);
    assert.equal((await runs.finish(run.id, { status: 'failed' })).status, 'succeeded'); // a finished run stays finished
    assert.equal((await runs.events(run.id)).length, 1);
    const ct = await runs.start('ct', { kind: '수집', title: '프로젝트 수집' }); // CT has no feature schema
    assert.equal(ct.target, null);
    await assert.rejects(runs.record('rd', { kind: 'export', title: 'PNG' }, async () => { throw new Error('디스크 없음'); }), /디스크 없음/);
    const failed = (await runs.list({ feature: 'rd' })).runs[0]!;
    assert.equal(failed.status, 'failed');
    assert.equal((await runs.events(failed.id))[0]!.message, '디스크 없음');
    const page1 = await runs.list({ limit: 2 });
    const page2 = await runs.list({ limit: 2, before: page1.nextCursor! });
    assert.equal(page1.runs.length + page2.runs.length, 3);
    await assert.rejects(runs.events('00000000-0000-4000-8000-000000000000'), RunNotFound);
  });
});

test('DB keeps a feature row to its own feature, and fixed feature ids survive restarts', { skip }, async () => {
  await fresh(async database => {
    const runs = new RunStore(database.db);
    const rd = await runs.start('rd', { kind: 'export', title: 'PNG' });
    await assert.rejects(database.db.execute(sql`insert into tc.run (run_id) values (${rd.id})`)); // an RD run cannot get a TC detail
    await assert.rejects(database.db.execute(sql`insert into tc.run (run_id, feature_id) values (${rd.id}, 4)`)); // nor by claiming its id
    const again = await openDatabase(url!); // a restart registers the features again
    await again.close();
    const rows = (await database.db.execute(sql`select id, key from common.feature order by id`)).rows;
    assert.deepEqual(rows.map(r => `${r.id}:${r.key}`), ['1:ct', '2:tc', '3:key-tagger', '4:rd', '5:api-factory', '6:safe-room', '7:git-tracker']);
    const [identity] = (await database.db.execute(sql`select is_identity from information_schema.columns where table_schema = 'common' and table_name = 'feature' and column_name = 'id'`)).rows;
    assert.equal(identity!.is_identity, 'NO');
  });
});

test('file and PostgreSQL log stores find the same entries', { skip }, async () => {
  await fresh(async ({ db }) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ct-logs-'));
    try {
      const stores = [new FileLogStore(dir), new PgLogStore(db)];
      for (const store of stores) {
        await store.append(input('a', { message: '배포 완료', event: 'deploy', context: { status: 'failed', repository: 'org/app' } }));
        await store.append(input('b', { message: 'push 받음', event: 'push' }));
      }
      await stores[0]!.append(input('c', { context: { status: 'failed', repository: 'org/zz' } })); // keys in the other order
      await stores[1]!.append(input('c', { context: { status: 'failed', repository: 'org/zz' } }));
      for (const search of ['배포', 'DEPLOY', 'failed', 'org/app', '완료 deploy', 'status', '"status"', 'org/app failed', 'failed org/app', 'org/zz failed', 'failed org/zz']) {
        const [file, pg] = await Promise.all(stores.map(store => store.query({ search })));
        assert.equal(pg!.total, file!.total, `검색어 ${search}`);
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

test('run API: browser writes need the same origin; bad cursors are 400; CT takes no detail', { skip }, async () => {
  await fresh(async database => {
    const app = await buildApp({ hosts: ['ct.test'], devOrigins: [], dist: tmpdir(), logs: new PgLogStore(database.db), logSources: () => [], logToken: () => undefined,
      runs: new RunStore(database.db), db: async () => ({ configured: true, connected: true, logStore: 'postgres', message: '' }), features: [], projects: async () => ({}) });
    const send = (method: 'POST' | 'PATCH', url: string, payload: unknown, origin = 'http://ct.test') =>
      app.inject({ method, url, headers: { host: 'ct.test', origin, 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
    const get = (url: string) => app.inject({ url, headers: { host: 'ct.test' } });
    try {
      assert.equal((await send('POST', '/api/rd/runs', { kind: 'export', title: 'PNG' }, 'https://evil.test')).statusCode, 403);
      assert.equal((await send('POST', '/api/nope/runs', { kind: 'export', title: 'PNG' })).statusCode, 400);
      assert.equal((await send('POST', '/api/ct/runs', { kind: 'sync', title: '수집', target: 'x' })).statusCode, 400);
      assert.equal((await send('POST', '/api/ct/runs', { kind: 'sync', title: '수집' })).statusCode, 201);
      const started = await send('POST', '/api/rd/runs', { kind: 'export', title: 'PNG 내보내기', target: '프레임 1.png' });
      assert.equal(started.statusCode, 201);
      const id = started.json().id as string;
      assert.equal((await send('POST', `/api/runs/${id}/events`, { level: 'info', message: '저장' })).statusCode, 201);
      assert.equal((await send('PATCH', `/api/runs/${id}`, { status: 'succeeded' })).json().status, 'succeeded');
      assert.equal((await send('PATCH', `/api/runs/${id}`, { status: 'running' })).statusCode, 400);
      assert.equal((await get(`/api/runs/${id}/events`)).json().events.length, 1);
      assert.equal((await get('/api/runs/00000000-0000-4000-8000-000000000000')).statusCode, 404);
      assert.equal((await get(`/api/runs?before=${encodeURIComponent('2026-13-01T00:00:00.000Z|' + id)}`)).statusCode, 400);
      assert.equal((await get(`/api/logs?before=${encodeURIComponent('2026-13-01T00:00:00.000Z|' + 'a'.repeat(64))}`)).statusCode, 400);
      assert.equal((await get(`/api/runs?before=${encodeURIComponent('2026-02-30T00:00:00.000Z|' + id)}`)).statusCode, 400); // not a real day
      assert.equal((await get(`/api/runs?before=${encodeURIComponent('2026-02-01T00:00:00.000Z|' + '1'.repeat(36))}`)).statusCode, 400); // not a UUID
      assert.equal((await get(`/api/runs?before=${encodeURIComponent('2026-02-01T00:00:00.000Z|' + id)}`)).statusCode, 200);
    } finally { await app.close(); }
  });
});

test('feature work is recorded from what the feature reports, and recording never holds the request', { skip }, async () => {
  await fresh(async database => {
    const runs = new RunStore(database.db);
    let handledAt = 0;
    const respond = (res: import('node:http').ServerResponse, body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const features: FeatureMount[] = [
      { key: 'safe-room', runKind: (m, r) => m === 'POST' && r === '/sync/commit' ? '커밋' : null, handle: async (_req, res, u) => {
        if (u.pathname !== '/api/safe-room/sync/commit') return false;
        handledAt = Date.now(); respond(res, { message: 'ok' }); return true;
      } },
      { key: 'key-tagger', runKind: () => 'local:savePreset', handle: async (_req, res) => { reportRun(res, { status: 'failed', message: '이름이 올바르지 않습니다.' }); respond(res, { ok: false }); return true; } },
      { key: 'api-factory', runKind: () => '대기열 실행', handle: async (_req, res) => { reportRun(res, { status: 'failed', message: '대상 없음' }); respond(res, { status: 'failed' }); return true; } },
      { key: 'tc', runKind: () => 'POST /init', handle: async (_req, res) => { reportRun(res, { record: false }); respond(res, { preview: true }); return true; } },
    ];
    const app = await buildApp({ hosts: ['ct.test'], devOrigins: [], dist: tmpdir(), logs: new PgLogStore(database.db), logSources: () => [], logToken: () => undefined,
      runs, db: async () => ({ configured: true, connected: true, logStore: 'postgres', message: '' }), features, projects: async () => ({}) });
    const post = (url: string) => app.inject({ method: 'POST', url, headers: { host: 'ct.test' } });
    const settle = () => new Promise(resolve => setTimeout(resolve, 300)); // runs finish after the response closes
    try {
      assert.equal((await post('/api/key-tagger/call/local%3AsavePreset')).statusCode, 200);
      assert.equal((await post('/api/tc/init')).statusCode, 200);
      await settle();
      const kt = (await runs.list({ feature: 'key-tagger' })).runs;
      assert.deepEqual([kt.length, kt[0]!.status], [1, 'failed']); // a 200 that the feature reports as failed
      assert.equal((await runs.events(kt[0]!.id))[0]!.message, '이름이 올바르지 않습니다.');
      assert.equal((await runs.list({ feature: 'tc' })).runs.length, 0); // a preview is not a run

      // A lost event must not leave the run running: the finish is tried on its own.
      const addEvent = runs.addEvent.bind(runs);
      runs.addEvent = async () => { throw new Error('이벤트 저장 실패(모의)'); };
      assert.equal((await post('/api/api-factory/queue/0123456789abcdef01234567/run')).statusCode, 200);
      await settle();
      runs.addEvent = addEvent;
      const factory = (await runs.list({ feature: 'api-factory' })).runs;
      assert.deepEqual([factory.length, factory[0]!.status], [1, 'failed']);

      // Hold common.run locked: the feature request must still be handled at once and recorded after the lock goes.
      const locker = await database.pool.connect();
      try {
        await locker.query('begin');
        await locker.query('lock table common.run in access exclusive mode');
        const sent = Date.now();
        const response = await post('/api/safe-room/sync/commit');
        assert.equal(response.statusCode, 200);
        assert.ok(handledAt - sent < 400, `처리기 시작이 ${handledAt - sent}ms 늦음`);
        await locker.query('commit');
      } finally { locker.release(); }
      await settle();
      const recorded = (await runs.list({ feature: 'safe-room' })).runs;
      assert.deepEqual([recorded.length, recorded[0]!.kind, recorded[0]!.status, recorded[0]!.target, recorded[0]!.summary.statusCode], [1, '커밋', 'succeeded', '/api/safe-room/sync/commit', 200]);
    } finally { await app.close(); }
  });
});
