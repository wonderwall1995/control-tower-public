// PR feature without a database (REQ-0024): timeline mapping, central settings and the ProjectsV2 calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../settings.ts';
import { archiveItems } from './timeline.ts';
import { readGitTrackerSettings, saveGitTrackerSettings } from './settings.ts';
import { ProjectsBoard } from './board.ts';
import { gitHub, type GitHub } from '../github.ts';
import { GitTrackerSync } from './sync.ts';
import Fastify from 'fastify';
import { gitTrackerRoutes } from './routes.ts';
import type { GitTrackerStore } from './store.ts';

test('repository refresh only reads the opened target and shares concurrent reads', async t => {
  const settings = { read: async () => ({ value: { repos: ['org/app', 'org/other'] }, secrets: { githubToken: 't' } }) } as unknown as SettingsStore;
  const urls: string[] = [];
  const github: GitHub = {
    rest: async <T>(url: string) => {
      if (!url.includes('/pulls?')) return { full_name: url.slice(7), permissions: { pull: url !== '/repos/org/unknown' } } as T;
      urls.push(url);
      return [] as T;
    },
    restPages: async () => ({ items: [], complete: true }),
    graphql: async () => { throw new Error('not used'); },
  };
  const store = {} as GitTrackerStore;
  const sync = new GitTrackerSync({ store, settings, runs: null, client: () => github });
  const app = Fastify();
  t.after(() => app.close());
  await gitTrackerRoutes(app, { settings, store, sync, runs: null, sameOrigin: request => request.headers.origin === 'http://ct.test' });
  const post = (name: string, origin = 'http://ct.test') => app.inject({
    method: 'POST', url: `/api/git-tracker/repositories/org/${name}/sync`, headers: { origin },
  });
  assert.equal((await post('app', 'https://other.test')).statusCode, 403);
  assert.equal((await post('unknown')).statusCode, 400);
  assert.equal(urls.length, 0);
  const result = await post('app');
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.json(), { pulls: 0, updated: 0 });
  assert.deepEqual(urls.map(url => url.split('?')[0]), ['/repos/org/app/pulls']);
  urls.length = 0;
  await Promise.all([sync.syncAll(), sync.syncRepository('org/app')]);
  assert.deepEqual(urls.map(url => url.split('?')[0]), ['/repos/org/app/pulls']);
});

test('change reads require repository access and compare only validated commit IDs', async t => {
  const settings = { read: async () => ({ value: { repos: ['org/app'] }, secrets: { githubToken: 't' } }) } as unknown as SettingsStore;
  const app = Fastify();
  t.after(() => app.close());
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  const file = { filename: 'new.ts', previous_filename: 'old.ts', status: 'renamed', additions: 1, deletions: 2, patch: '-old\n+new' };
  const calls: string[] = [];
  await gitTrackerRoutes(app, {
    settings, store: null, sync: null, runs: null, sameOrigin: () => true,
    client: () => ({
      rest: async <T>(path: string) => {
        if (!path.includes('?')) return { full_name: path.slice(7), permissions: { pull: path === '/repos/org/app' } } as T;
        calls.push(path);
        if (path.includes('/commits?')) return [{ sha: head, commit: { message: 'subject\nbody', committer: null } }] as T;
        return { files: [file], merge_base_commit: { sha: base } } as T;
      },
      restPages: async <T>(path: string) => {
        calls.push(path);
        return { items: [file] as T[], complete: false };
      },
      graphql: async () => { throw new Error('not used'); },
    }),
  });
  const url = '/api/git-tracker/repositories/org/app';
  const compare = (head: string) => app.inject({ method: 'POST', url: url + '/compare', payload: { base, head } });
  assert.equal((await compare('../other')).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/git-tracker/pulls/org/other/7/files' })).statusCode, 400);
  assert.equal(calls.length, 0);
  const commits = await app.inject({ method: 'POST', url: url + '/commits' });
  assert.deepEqual(commits.json(), [{ sha: head, subject: 'subject', date: null }]);
  const files = await app.inject({ method: 'POST', url: '/api/git-tracker/pulls/org/app/7/files' });
  assert.equal(files.json().partial, true);
  assert.equal(files.json().files[0].previousPath, 'old.ts');
  const result = await compare(head);
  assert.equal(result.json().mergeBase, base);
  assert.equal(result.json().files[0].patch, file.patch);
  assert.deepEqual(calls, ['/repos/org/app/commits?per_page=100', '/repos/org/app/pulls/7/files', `/repos/org/app/compare/${base}...${head}?per_page=1`]);
});

test('account lookup selects the saved token and never returns secret values', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'gt-repos-'));
  const settings = new SettingsStore(dir);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  await settings.write('github', { accounts: [{ id: 'a', login: 'one' }, { id: 'b', login: 'two' }] }, { a: 'first', b: 'second' });
  await settings.write('git-tracker', { repos: ['org/old'], github: { pollMinutes: 12, account: 'b' } }, { jiraApiToken: 'kept' });
  await gitTrackerRoutes(app, {
    settings, store: null, sync: null, runs: null, sameOrigin: () => true,
    client: token => ({
      rest: async () => { throw new Error('not used'); },
      graphql: async () => { throw new Error('not used'); },
      restPages: async <T>(path: string) => {
        assert.equal(token, 'second');
        assert.equal(path, '/user/repos?sort=updated');
        return { items: [{ full_name: 'org/new', private: true }] as T[], complete: false };
      },
    }),
  });
  const url = '/api/git-tracker/repositories';
  const result = await app.inject({ method: 'POST', url });
  assert.deepEqual(result.json(), { repos: ['org/new'], complete: false, account: 'b', login: 'two' });
  await settings.write('git-tracker', { github: { account: 'missing' } }, {});
  assert.equal((await app.inject({ method: 'POST', url })).statusCode, 400);
});

const input = (patch: Record<string, unknown> = {}) => ({ github: { pollMinutes: 5 }, repos: [], bts: { kind: null,
  projectsV2: { ownerType: 'user' as const, owner: '', number: null, repository: '' }, testrail: { url: '', user: '' }, jira: { url: '', email: '', project: '' } }, ...patch });

test('projects paginate across owners, isolate inaccessible organizations and reject stale account writes', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const settings = { read: async (section: string) => section === 'github'
    ? { value: { accounts: [{ id: 'a', login: 'me' }] }, secrets: { a: 't' } }
    : { value: { github: { account: 'a' }, bts: { kind: 'projects-v2' } }, secrets: {} } } as unknown as SettingsStore;
  const page = (nodes: unknown[], next?: string) => ({ nodes, pageInfo: { hasNextPage: !!next, endCursor: next ?? null } });
  const github: GitHub = {
    rest: async () => { throw new Error('not used'); },
    restPages: async () => ({ items: [], complete: true }),
    graphql: async <T>(query: string, vars?: Record<string, unknown>) => {
      if (query.includes('organizations(')) return { viewer: { organizations: page([{ login: 'team' }, { login: 'blocked' }]) } } as T;
      if (query.includes('viewer { login')) return { viewer: { login: 'me' } } as T;
      if (vars?.owner === 'blocked') throw new Error('denied');
      const scope = vars?.owner === 'me' ? 'user' : 'organization';
      const number = vars?.after ? 2 : 1;
      return { [scope]: { projectsV2: page([{ number, id: scope + number, title: 'Board', closed: false }],
        scope === 'user' && number === 1 ? 'next' : undefined) } } as T;
    },
  };
  await gitTrackerRoutes(app, { settings, store: null, sync: null, runs: null, sameOrigin: () => true, client: () => github });
  const response = await app.inject({ method: 'POST', url: '/api/git-tracker/projects' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().projects.map((p: { id: string }) => p.id), ['user1', 'user2', 'organization1']);
  assert.equal(response.json().errors.length, 1);
  const write = await app.inject({ method: 'POST', url: '/api/git-tracker/board/items?account=old&ownerType=user&owner=me&number=1', payload: { title: 'test' } });
  assert.equal(write.statusCode, 409);
});

test('a read-only token or board cannot send a project mutation', async () => {
  const client = gitHub('test', async () => new Response('{}', { headers: { 'x-oauth-scopes': 'repo, read:project' } }));
  let canUpdate = true;
  const github: GitHub = {
    ...client,
    graphql: async <T>(query: string) => {
      assert.ok(query.startsWith('query'));
      return { user: { projectV2: { id: 'P', title: 'QA', viewerCanUpdate: canUpdate, closed: false,
        fields: { nodes: [] }, items: { nodes: [], pageInfo: { hasNextPage: false } } } } } as T;
    },
  };
  const target = new ProjectsBoard(github, { ownerType: 'user', owner: 'me', number: 1, repository: '' });
  assert.equal((await target.read()).canWrite, false);
  await assert.rejects(target.create({ title: 'new', body: '' }), /읽기 전용/);
  canUpdate = false;
  const readOnly = new ProjectsBoard({ ...github, projectWriteScope: async () => true }, { ownerType: 'user', owner: 'me', number: 1, repository: '' });
  await assert.rejects(readOnly.update('I1', { title: 'changed' }), /읽기 전용/);
});

test('timeline events become archive items; unknown events are kept, nothing is dropped', () => {
  const items = archiveItems([
    { event: 'commented', id: 1, user: { login: 'kim' }, body: 'LGTM?', created_at: '2026-12-01T00:00:00Z', html_url: 'u1' },
    { event: 'reviewed', id: 2, user: { login: 'lee' }, body: '', state: 'approved', submitted_at: '2026-12-01T01:00:00Z' },
    { event: 'committed', sha: 'abc123', message: 'fix', author: { name: 'park', date: '2026-12-01T02:00:00Z' } },
    { event: 'line-commented', comments: [{ id: 3, user: { login: 'kim' }, body: 'nit', created_at: '2026-12-01T03:00:00Z', path: 'a.ts', line: 4 }] },
    { event: 'labeled', id: 4, actor: { login: 'kim' }, label: { name: 'bug' }, created_at: '2026-12-01T04:00:00Z' },
    { event: 'cross-referenced', actor: { login: 'choi' }, created_at: '2026-12-01T05:00:00Z', source: { issue: { number: 9, title: 'x', repository: { full_name: 'o/r' } } } },
    { event: 'some-new-event', id: 5, actor: { login: 'bot' }, created_at: '2026-12-01T06:00:00Z' },
  ]);
  assert.deepEqual(items.map(i => `${i.githubId}|${i.kind}|${i.author}|${i.body}`), [
    'comment:1|comment|kim|LGTM?', 'review:2|review|lee|', 'commit:abc123|commit|park|fix', 'review_comment:3|line_comment|kim|nit',
    'event:4|event|kim|labeled: bug', 'event:cross-referenced:2026-12-01T05:00:00Z:choi:o/r#9 x|event|choi|cross-referenced: o/r#9 x', 'event:5|event|bot|some-new-event']);
  assert.deepEqual(items[3]!.data, { path: 'a.ts', line: 4 });
});

test('central settings keep secrets out of the page; empty clears, missing keeps; input is validated', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ct-settings-'));
  try {
    const store = new SettingsStore(dir);
    const saved = await saveGitTrackerSettings(store, { ...input({ repos: ['org/app', 'org/app', ' org/api '] }), github: { pollMinutes: 3, token: 'ghp_secret', webhookToken: 'hook' } } as never);
    assert.deepEqual([saved.github.tokenSet, saved.github.webhookTokenSet, saved.repos], [true, true, ['org/app', 'org/api']]);
    const live = path.join(dir, 'generations', JSON.parse(await readFile(path.join(dir, 'current.json'), 'utf8')).generation);
    assert.ok(!(await readFile(path.join(live, 'settings.json'), 'utf8')).includes('ghp_secret')); // secrets stay in their own file
    for (const repo of ['../app', 'org/.', 'org/..', './app']) {
      await assert.rejects(saveGitTrackerSettings(store, input({ repos: [repo] }) as never), /owner\/name/);
    }
    const kept = await saveGitTrackerSettings(store, input({ github: { pollMinutes: 3, webhookToken: '' } }) as never);
    assert.deepEqual([kept.github.tokenSet, kept.github.webhookTokenSet], [true, false]);
    assert.equal((await readGitTrackerSettings(store)).secrets.githubToken, 'ghp_secret');
    await assert.rejects(saveGitTrackerSettings(store, input({ repos: ['not a repo'] }) as never), /owner\/name/);
    await assert.rejects(saveGitTrackerSettings(store, { ...input(), bts: { ...input().bts, jira: { url: 'http://jira.local', email: '', project: '' } } } as never), /https/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('ProjectsV2 board: reads Status options and items; creates an issue on the board; closes, labels and moves an item', async () => {
  const calls: string[] = [];
  const project = { viewerCanUpdate: true, closed: false, id: 'P1', title: 'QA', fields: { nodes: [{ id: 'F1', name: 'Status', options: [{ id: 'todo', name: 'Todo' }, { id: 'done', name: 'Done' }] }, {}] },
    items: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'I1', status: { optionId: 'todo' }, content: { __typename: 'Issue', id: 'C1', number: 7, title: 'bug', body: '', state: 'OPEN', url: 'u', repository: { nameWithOwner: 'org/app' }, labels: { nodes: [] } } },
      { id: 'I2', status: null, content: { __typename: 'DraftIssue', id: 'D1', title: 'idea', body: '' } }] } };
  const github: GitHub = {
    rest: async () => { throw new Error('rest not used'); }, restPages: async () => ({ items: [], complete: true }),
    graphql: async <T>(query: string) => {
      const name = /(?:query|mutation)[^{]*\{\s*(\w+)/.exec(query)?.[1] ?? '';
      calls.push(name);
      if (name === 'user') return { user: { projectV2: project } } as T;
      if (name === 'repository') return { repository: { id: 'R1', labels: { nodes: [{ id: 'L1', name: 'bug', color: 'f00' }] } } } as T;
      if (name === 'createIssue') return { createIssue: { issue: { id: 'C9' } } } as T;
      if (name === 'addProjectV2ItemById') return { addProjectV2ItemById: { item: { id: 'I9' } } } as T;
      return {} as T;
    },
  };
  const target = new ProjectsBoard(github, { ownerType: 'user', owner: 'me', number: 1, repository: 'org/app' });
  const board = await target.read();
  assert.deepEqual([board.statusFieldId, board.options.length, board.items.map(i => `${i.type}:${i.statusOptionId}`), board.labels.length], ['F1', 2, ['Issue:todo', 'DraftIssue:null'], 1]);
  calls.length = 0;
  await target.create({ title: 'new', body: 'b', statusOptionId: 'todo' });
  assert.deepEqual(calls.filter(c => !['user', 'repository'].includes(c)), ['createIssue', 'addProjectV2ItemById', 'updateProjectV2ItemFieldValue']);
  calls.length = 0;
  await target.update('I1', { state: 'closed', addLabelIds: ['L1'], statusOptionId: 'done', title: 'bug!' });
  assert.deepEqual(calls.filter(c => !['user', 'repository'].includes(c)), ['updateIssue', 'closeIssue', 'addLabelsToLabelable', 'updateProjectV2ItemFieldValue']);
  await assert.rejects(target.update('I2', { state: 'closed' }), /초안/);
  await assert.rejects(target.update('I1', { statusOptionId: 'nope' }), /Status/);
});

test('a board edit sends only the fields that changed, so an edit made by someone else in between is kept', async () => {
  const sent: { query: string; variables: Record<string, unknown> }[] = [];
  const project = { viewerCanUpdate: true, closed: false, id: 'P1', title: 'QA', fields: { nodes: [] }, items: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'I1', status: null,
    content: { __typename: 'Issue', id: 'C1', number: 7, title: '제목', body: '남이 고친 본문', state: 'OPEN', url: 'u', repository: { nameWithOwner: 'org/app' }, labels: { nodes: [] } } }] } };
  const github: GitHub = {
    rest: async () => { throw new Error('not used'); }, restPages: async () => ({ items: [], complete: true }),
    graphql: async <T>(query: string, variables: Record<string, unknown> = {}) => {
      if (query.startsWith('query')) return { user: { projectV2: project } } as T;
      sent.push({ query, variables });
      return {} as T;
    },
  };
  await new ProjectsBoard(github, { ownerType: 'user', owner: 'me', number: 1, repository: '' }).update('I1', { title: '새 제목' });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]!.variables, { id: 'C1', title: '새 제목' });
  assert.ok(!sent[0]!.query.includes('body'), sent[0]!.query);
});

test('stop() waits for a pull request read that was still reading the settings, and later reads are refused', async () => {
  let saved = 0;
  // Settings that answer slowly: the read is in flight before the sync has a GitHub client.
  const settings = { read: async () => { await new Promise(resolve => setTimeout(resolve, 150)); return { value: { repos: ['org/app'] }, secrets: { githubToken: 't' } }; } };
  const store = { savePull: async () => { saved++; return { added: 0, changed: 0 }; }, updatedAt: async () => null };
  const pull = { node_id: 'P', number: 1, title: 't', state: 'open', merged_at: null, user: null, body: '', html_url: 'u', head: { ref: 'a' }, base: { ref: 'b' }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', closed_at: null };
  const github: GitHub = { rest: async <T>(url: string) => (url.endsWith('/app') ? { full_name: 'org/app', permissions: { pull: true } } : pull) as T, restPages: async <T>() => ({ items: [] as T[], complete: true }), graphql: async () => { throw new Error('not used'); } };
  const sync = new GitTrackerSync({ store: store as never, settings: settings as never, runs: null, client: () => github });
  const reading = sync.syncOne('org/app', 1);
  await sync.stop();
  assert.equal(saved, 1); // stop returned only after the read was stored
  await reading;
  await assert.rejects(sync.syncOne('org/app', 1), /멈춘/);
});
