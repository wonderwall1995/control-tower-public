import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { gitHub } from '../github.ts';
import type { SettingsStore } from '../settings.ts';
import { securityCheckerRoutes } from './routes.ts';

test('PR 검토는 두 커밋에 고정하고 조회 실패와 이전 판정을 분리한다', async t => {
  const app = Fastify();
  const root = await mkdtemp(path.join(tmpdir(), 'sc-review-'));
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const repo = 'team/sample';
  const entry = { id: 11, full_name: repo, permissions: { pull: true } };
  let head = 'a'.repeat(40);
  let drift = false;
  let allowChecks = false;
  const client = gitHub('fixture', async input => {
    const url = new URL(String(input)).pathname;
    if (url === '/user/repos') return Response.json([entry]);
    if (url.endsWith('/pulls')) return Response.json([{ number: 5, state: 'open', title: 'Example', body: 'omit' }]);
    if (url.endsWith('/pulls/5')) return Response.json({ base: { sha: 'c'.repeat(40) }, head: { sha: head }, changed_files: 2 });
    if (url.endsWith('/check-runs')) {
      if (!allowChecks) return new Response(null, { status: 403 });
      const sha = url.split('/').at(-2);
      return Response.json({ total_count: 1, check_runs: [{ id: 7, name: 'static', app: { id: 12 },
        head_sha: sha, status: 'completed', conclusion: sha === head ? 'success' : 'failure' }] });
    }
    if (url.endsWith('/files')) {
      if (drift) head = 'd'.repeat(40);
      return Response.json([{ filename: 'docs/policy.md', patch: 'omit' }, { filename: 'packages/web/a.test.ts' }]);
    }
    return Response.json(entry);
  });
  const settings = { read: async () => ({ value: { accounts: [{ login: 'test', id: 'one' }] }, secrets: { one: 'fixture' } }) } as unknown as SettingsStore;
  await securityCheckerRoutes(app, { settings, sameOrigin: () => true, reviewRoot: root, client: () => client });
  const post = (action: string, extra = {}) => app.inject({ method: 'POST', url: '/api/security-checker/' + action,
    payload: { account: 'one', repo, number: 5, ...extra } });
  assert.equal((await post('review')).statusCode, 403);
  await post('repositories');
  assert.ok(!(await post('pulls')).body.includes('omit'));
  assert.equal((await post('review', { number: -1 })).statusCode, 400);
  const first = await post('review');
  assert.equal(first.statusCode, 200);
  assert.ok(!first.body.includes('omit'));
  const run = first.json().runs[0];
  assert.equal(run.head, head);
  assert.equal(run.checksComplete, false);
  assert.deepEqual(run.documents, ['docs/policy.md']);
  assert.deepEqual(run.tests, ['packages/web/a.test.ts']);
  assert.deepEqual(run.areas, { web: 1, other: 1 });
  assert.equal(run.ai, undefined);
  const decision = { run: run.id, verdict: '미확인', note: '테스트 기록 확인' };
  assert.equal((await post('decision', { ...decision, note: ' ' })).statusCode, 400);
  assert.equal((await post('decision', decision)).json().decisions.length, 1);
  head = 'b'.repeat(40);
  assert.equal((await post('decision', decision)).statusCode, 409);
  drift = true;
  assert.equal((await post('review')).statusCode, 409);
  const history = (await post('history')).json();
  assert.equal(history.runs.length, 1);
  assert.notEqual(history.head, history.runs[0].head);
  assert.equal(history.decisions[0].note, decision.note);
  allowChecks = true;
  drift = false;
  const binding = { name: 'static', app: 12 };
  assert.equal((await post('review', { bindings: { static: binding, dependency: binding } })).statusCode, 400);
  const latest = (await post('review', { bindings: { static: binding } })).json().runs[0];
  assert.equal(latest.baseline.items[0].verdict, '조치 필요');
  assert.equal(latest.assessment.items[0].verdict, '충족');
  assert.equal(latest.assessment.items[1].verdict, '미확인');
});
