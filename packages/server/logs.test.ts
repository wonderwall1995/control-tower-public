import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { validateLog, validateQuery } from './logs.ts';
import { FileLogStore } from './log-file-store.ts';
import { buildApp } from './app.ts';
import { LogSources, workerEvent, workerOrigin } from './log-sources.ts';
import type { Project } from './collector.ts';
import type { LogInput } from '@control-tower/shared/logs.ts';

const input = (externalId: string, overrides: Partial<LogInput> = {}): LogInput => ({
  project: 'sample', source: 'test.source', kind: 'hook', level: 'info', event: 'webhook.received',
  message: 'push received', occurredAt: '2026-12-09T07:00:00.000Z', externalId, ...overrides,
});
async function fixture(run: (store: FileLogStore, directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), 'tower-logs-'));
  try { await run(new FileLogStore(directory), directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
test('archive persists, deduplicates concurrently and scopes delivery IDs by source/project', async () => {
  await fixture(async (store, directory) => {
    const results = await Promise.all(Array.from({ length: 8 }, () => store.append(input('same'))));
    assert.equal(results.filter(result => result.inserted).length, 1);
    await store.append(input('same', { project: 'other' }));
    await store.append(input('same', { source: 'other.source' }));
    const reopened = new FileLogStore(directory);
    assert.equal((await reopened.query()).total, 3);
    assert.equal((await reopened.append(input('same'))).inserted, false);
  });
});
test('archive filters and cursor pages without duplication; corrupt data fails visibly', async () => {
  await fixture(async (store, directory) => {
    for (let i = 0; i < 5; i++) await store.append(input(String(i), { kind: i === 0 ? 'task' : 'hook', level: i === 1 ? 'error' : 'info' }));
    const first = await store.query({ kind: 'hook', limit: 2 });
    const second = await store.query({ kind: 'hook', limit: 2, before: first.nextCursor! });
    assert.equal(first.total, 4); assert.equal(second.entries.length, 2); assert.equal(second.nextCursor, null);
    assert.equal(new Set([...first.entries, ...second.entries].map(entry => entry.id)).size, 4);
    assert.equal((await store.query({ kind: 'task' })).total, 1);
    assert.equal((await store.query({ level: 'error', search: 'PUSH' })).total, 1);
    await writeFile(path.join(directory, `${first.entries[0].id}.json`), '{broken');
    await assert.rejects(store.query());
  });
});
test('input validation rejects paths, invalid timestamps, nested or unapproved context; masks common credentials', () => {
  for (const value of [null, input('x', { project: '../outside' }), input('x', { occurredAt: 'not-a-date' }), input('x', { context: { authorization: 'private' } }), input('x', { context: { status: {} } } as never)]) assert.throws(() => validateLog(value));
  const cleaned = validateLog(input('x', { message: 'Bearer example-value token=example-value ghp_examplevalue' }));
  assert.ok(!cleaned.message.includes('example-value')); assert.ok(!cleaned.message.includes('ghp_examplevalue'));
  for (const query of ['limit=0', 'limit=101', 'kind=unknown', 'before=bad', 'project=..%2Fsecret']) assert.throws(() => validateQuery(new URLSearchParams(query)));
});
test('Worker mapping stores summaries without payload bodies, and blocks unsafe Worker origins', () => {
  const entry = workerEvent({ deliveryId: 'delivery-1', name: 'issues', receivedAt: Date.now(), payload: { action: 'opened', repository: { name: 'sample', full_name: 'owner/sample' }, issue: { body: 'private text' }, token: 'private text' } });
  assert.equal(entry.project, 'sample'); assert.ok(!JSON.stringify(entry).includes('private text'));
  assert.equal(workerOrigin('https://example.workers.dev/'), 'https://example.workers.dev');
  for (const url of ['http://example.workers.dev', 'https://example.workers.dev.evil.test', 'https://example.workers.dev/path', 'https://user:pass@example.workers.dev', 'https://127.0.0.1']) assert.throws(() => workerOrigin(url));
});
test('Worker collector never acknowledges, archives survive empty queue, and repeated deliveries deduplicate', async () => {
  await fixture(async store => {
    let empty = false;
    const calls: string[] = [];
    const sources = new LogSources(store, { root: path.join(tmpdir(), 'no-tower-projects'), workerUrl: 'https://example.workers.dev', workerToken: 'fixture-token',
      fetch: (async (url: string, options: RequestInit) => {
        calls.push(url); assert.equal(options.redirect, 'error'); assert.equal(options.method, undefined);
        return Response.json({ events: empty ? [] : [{ deliveryId: 'delivery-1', name: 'push', receivedAt: Date.now(), payload: {} }] });
      }) as typeof fetch });
    await sources.refresh(); await sources.refresh(); empty = true; await sources.refresh();
    assert.equal((await store.query({ kind: 'hook' })).total, 1);
    assert.equal(calls.length, 3); assert.ok(calls.every(url => url.endsWith('/events?limit=100')));
    await sources.stop();
  });
});
test('unconfigured Worker makes no network request and failures do not masquerade as empty success', async () => {
  await fixture(async store => {
    const sources = new LogSources(store, { root: tmpdir(), fetch: (() => { throw new Error('must not fetch'); }) as typeof fetch });
    await sources.refresh(); assert.equal(sources.status()[1].state, 'unconfigured'); await sources.stop();
    const failed = new LogSources(store, { root: tmpdir(), workerUrl: 'https://example.workers.dev', workerToken: 'fixture-token', fetch: (async () => Response.json({ wrong: [] })) as typeof fetch });
    await failed.refresh(); assert.equal(failed.status()[1].state, 'error'); await failed.stop();
  });
});
test('task observations persist through restart and distinguish observation from state transitions', async () => {
  await fixture(async (store, directory) => {
    const project: Project = { id: 'sample', branch: null, head: null, changed: null, verification: null, issues: [], tasks: [{ number: 1, title: 'work', status: '진행 중' }] };
    const sources = new LogSources(store, { root: tmpdir() });
    await sources.observeTasks([project]); await sources.observeTasks([project]);
    const restarted = new LogSources(new FileLogStore(directory), { root: tmpdir() });
    await restarted.observeTasks([project]); assert.equal((await store.query()).total, 1);
    project.tasks[0].status = '완료'; await restarted.observeTasks([project]);
    const page = await store.query(); assert.equal(page.total, 2);
    assert.equal(page.entries[0].event, 'task.status.changed'); assert.equal(page.entries[0].context?.previousStatus, '진행 중');
    assert.equal(page.entries[1].event, 'task.observed');
  });
});
test('HTTP ingestion authenticates and validates, supports idempotency and filtered reads', async () => {
  await fixture(async store => {
    let token: string | undefined = 'fixture-token';
    const app = await buildApp({ hosts: ['ct.test'], devOrigins: [], dist: tmpdir(), logs: store, logSources: () => [], logToken: () => token, runs: null,
      db: async () => ({ configured: false, connected: false, logStore: 'file', message: '' }), features: [], projects: async () => ({}) });
    const post = (payload: string, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/api/logs', headers: { host: 'ct.test', 'content-type': 'application/json', authorization: 'Bearer fixture-token', ...headers }, payload });
    const get = (url: string, method: 'GET' | 'DELETE' = 'GET') => app.inject({ method, url, headers: { host: 'ct.test' } });
    try {
      assert.equal((await post(JSON.stringify(input('http')), { authorization: 'Bearer wrong' })).statusCode, 401);
      assert.equal((await post(JSON.stringify(input('http')), { origin: 'https://evil.test' })).statusCode, 403);
      token = undefined;
      assert.equal((await post(JSON.stringify(input('http')))).statusCode, 503);
      token = 'fixture-token';
      assert.equal((await post(JSON.stringify(input('http')), { 'content-type': 'text/plain' })).statusCode, 415);
      assert.equal((await post('{bad')).statusCode, 400);
      assert.equal((await post(JSON.stringify(input('http')))).statusCode, 201);
      assert.equal((await post(JSON.stringify(input('http')))).statusCode, 200);
      assert.equal((await get('/api/logs?limit=101')).statusCode, 400);
      assert.equal((await get('/api/logs?project=sample&kind=hook')).json().total, 1);
      assert.equal((await get('/api/logs/sources')).statusCode, 200);
      assert.equal((await get('/api/logs', 'DELETE')).statusCode, 405);
      assert.equal((await post('x'.repeat(17 * 1024))).statusCode, 413);
      assert.equal((await app.inject({ method: 'GET', url: '/api/logs', headers: { host: 'evil.example' } })).statusCode, 403);
      assert.equal((await get('/api/runs')).statusCode, 503); // no database: runs are off, not empty
      assert.equal((await get('/api/docs/json')).json().info.title, 'Control Tower API');
    } finally { await app.close(); }
  });
});
