import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { gitHub } from '../github.ts';
import type { SettingsStore } from '../settings.ts';
import { saveRun } from './scanner/history.ts';
import { scanDirectory } from './scanner/tracking.ts';
import { securityCheckerRoutes } from './routes.ts';

async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-issue-'));
  const app = Fastify();
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const repo = 'team/sample';
  const entry = { full_name: repo, id: 11, permissions: { pull: true } };
  const state = { open: true, private: true, publicBoard: false, write: true, sameOrigin: true, gt: 'one',
    head: 'a'.repeat(40), creates: 0, adds: 0, linkFailure: false, lost: false, body: '' };
  const settings = { read: async (section: string) => section === 'git-tracker'
    ? { value: { github: { account: state.gt }, bts: { kind: 'projects-v2' } }, secrets: {} }
    : { value: { accounts: [{ login: 'test', id: 'one' }] }, secrets: { one: 'fixture' } } } as unknown as SettingsStore;
  const client = gitHub('fixture', async (input, init) => {
    const url = new URL(String(input)).pathname;
    if (url === '/user/repos') return Response.json([entry]);
    if (url === '/user') return Response.json({}, { headers: { 'x-oauth-scopes': 'project' } });
    if (url.endsWith('/pulls/5')) return Response.json({ base: { sha: 'base' }, head: { sha: state.head } });
    if (url.endsWith('/dependabot/alerts/4')) return Response.json({ number: 4, state: state.open ? 'open' : 'fixed',
      dependency: { package: { name: 'demo' }, manifest_path: 'package.json' },
      security_advisory: { ghsa_id: 'GHSA-demo', severity: 'high', summary: 'sample' },
      security_vulnerability: { vulnerable_version_range: '<2', first_patched_version: { identifier: '2' } } });
    if (url !== '/graphql') return Response.json(entry);
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.includes('createIssue')) {
      state.creates++;
      state.body = variables.body;
      if (state.lost) throw new Error('lost');
      return Response.json({ data: { createIssue: { issue: { id: 'I', number: 17 } } } });
    }
    if (query.includes('addProjectV2ItemById')) {
      state.adds++;
      if (state.linkFailure || variables.content !== 'I' || variables.project !== 'P') return Response.json({ errors: [{}] });
      return Response.json({ data: { addProjectV2ItemById: { item: { id: 'item' } } } });
    }
    return Response.json({ data: { repository: { id: 'R', nameWithOwner: repo, visibility: state.private ? 'PRIVATE' : 'PUBLIC',
      hasIssuesEnabled: true, isArchived: false }, node: { id: 'P', title: 'QA', url: 'board', public: state.publicBoard, closed: false, viewerCanUpdate: state.write } } });
  });
  await securityCheckerRoutes(app, { settings, client: () => client, sameOrigin: () => state.sameOrigin, reviewRoot: root });
  const post = (action: string, extra = {}) => app.inject({ method: 'POST', url: '/api/security-checker/' + action,
    payload: { account: 'one', repo, project: 'P', ...extra } });
  await post('repositories');
  return { post, state, root };
}

test('경고 한 건 미리보기 → 이슈 생성 → 보드 실패 후 기존 이슈만 연결', async t => {
  const { post, state } = await setup(t);
  const source = { alert: 4 };
  const preview = (await post('issue-preview', source)).json();
  assert.match(preview.body, /<2 → 2/);
  assert.equal(state.creates, 0);
  state.linkFailure = true;
  const send = () => post('issue', { ...source, digest: preview.digest, body: 'ignored' });
  const results = await Promise.all([send(), send()]);
  assert.equal(results.filter(r => r.statusCode === 200).length, 1);
  assert.deepEqual(results.find(r => r.statusCode === 200)?.json(), { issue: 17, linked: false, reused: false });
  assert.equal(state.body, preview.body);
  state.linkFailure = false;
  const again = (await post('issue-preview', source)).json();
  assert.equal(again.existing, 17);
  assert.deepEqual((await post('issue', { ...source, digest: again.digest })).json(), { issue: 17, linked: true, reused: true });
  assert.equal(state.creates, 1);
  assert.equal(state.adds, 2);
});

test('게시 직전 출처·GT 계정·공개 범위·권한·경고 상태와 미리보기 검증', async t => {
  const { post, state } = await setup(t);
  const { digest } = (await post('issue-preview', { alert: 4 })).json();
  const publish = () => post('issue', { alert: 4, digest });
  for (const change of [{ sameOrigin: false }, { gt: 'other' }, { private: false }, { publicBoard: true }, { write: false }, { open: false }]) {
    const before = { ...state };
    Object.assign(state, change);
    assert.ok((await publish()).statusCode >= 400);
    assert.equal(state.creates, 0);
    Object.assign(state, before);
  }
  assert.equal((await post('issue', { alert: 4, digest: '0'.repeat(64) })).statusCode, 400);
  assert.equal((await post('issue', { alert: 4 })).statusCode, 400);
  state.lost = true;
  assert.equal((await publish()).statusCode, 400);
  assert.equal((await publish()).statusCode, 400);
  assert.equal(state.creates, 1);
});

test('현재 PR에서 사람이 조치 필요로 확정한 질문만 허용하고 코드 인용은 제외', async t => {
  const { post, state, root } = await setup(t);
  const dir = path.join(root, '11', '5');
  await mkdir(dir, { recursive: true });
  const id = '1.2.4';
  const source = { number: 5, review: 'review', question: id };
  await writeFile(path.join(dir, 'review.json'), JSON.stringify({ kind: 'ai', id: 'review', base: 'base', head: state.head,
    items: [{ id }], runs: [{ answers: [{ id, final: '조치 필요', reason: '분석', next: '재검토',
      evidence: [{ path: 'sample.ts', line: 42, check: '일치', quote: 'omit-me' }] }] }] }));
  assert.equal((await post('issue-preview', source)).statusCode, 409);
  assert.equal((await post('confirm', { ...source, verdict: '조치 필요', note: '확인 근거' })).statusCode, 200);
  const preview = (await post('issue-preview', source)).json();
  assert.match(preview.body, /확인 근거[\s\S]*sample.ts:42[\s\S]*재검토/);
  assert.doesNotMatch(preview.body, /omit-me/);
  const head = state.head;
  state.head = 'b'.repeat(40);
  assert.equal((await post('issue', { ...source, digest: preview.digest })).statusCode, 409);
  state.head = head;
  await post('confirm', { ...source, verdict: '충족', note: '변경' });
  assert.equal((await post('issue', { ...source, digest: preview.digest })).statusCode, 409);
  assert.equal(state.creates, 0);
});

test('스크립트 발견 조치와 재검사 비교, 이슈 미리보기', async t => {
  const { post, root, state } = await setup(t);
  const dir = scanDirectory(path.join(root, '11'), 'one');
  const run = 'a'.repeat(36);
  const finding = { tool: 'Gitleaks', rule: 'test', file: 'demo.ts', line: 3 };
  const base = { id: run, repo: 'team/sample', head: state.head, branch: 'main', time: '2026-01-01',
    state: 'done' as const, findings: [finding], steps: [{ tool: 'Gitleaks', state: 'done' as const }],
    files: [{ path: 'demo.ts', checked: ['Gitleaks'] }] };
  await saveRun(dir, base);
  const issue = await post('issue-preview', { script: run, index: 0 });
  assert.equal(issue.statusCode, 200);
  assert.match(issue.json().body, /demo.ts/);
  assert.equal(state.creates, 0);
  assert.equal((await post('script-treat', { run, index: 0, state: '검토 중', note: '확인' })).statusCode, 200);
  assert.equal((await post('script-detail', { run })).json().findings[0].treatment.state, '검토 중');
  const next = 'b'.repeat(36);
  await saveRun(dir, { ...base, id: next, time: '2026-01-02', findings: [] });
  assert.equal((await post('script-detail', { run: next })).json().missing[0].comparison, '해결 후보');
  await saveRun(dir, { ...base, id: next, time: '2026-01-02', findings: [], files: [] });
  assert.equal((await post('script-detail', { run: next })).json().missing[0].comparison, '비교 불가');
});
