// PR feature against a real PostgreSQL (REQ-0024), with a fake GitHub. Runs only with CONTROL_TOWER_TEST_DATABASE_URL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildApp } from '../app.ts';
import { PgLogStore } from '../db/logs.ts';
import { RunStore } from '../db/runs.ts';
import { fresh, skip } from '../db/test-database.ts';
import { SettingsStore } from '../settings.ts';
import type { GitHub } from '../github.ts';
import { gitTrackerRoutes } from './routes.ts';
import { saveGitTrackerSettings } from './settings.ts';
import { GitTrackerStore } from './store.ts';
import { GitTrackerSync } from './sync.ts';

test('pull requests are archived read-only; my comments and memo sit around them; signals and writes are guarded', { skip }, async () => {
  await fresh(async database => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ct-pr-'));
    let updatedAt = '2026-12-01T10:00:00Z';
    let timeline: unknown[] = [
      { event: 'commented', id: 1, user: { login: 'kim' }, body: '첫 의견', created_at: '2026-12-01T09:00:00Z' },
      { event: 'reviewed', id: 2, user: { login: 'lee' }, body: '승인', state: 'approved', submitted_at: '2026-12-01T09:30:00Z' },
    ];
    const pullJson = () => ({ node_id: 'PR_1', number: 7, title: '결제 수정', state: 'open', draft: false, merged_at: null, user: { login: 'park' }, body: '본문',
      html_url: 'https://github.com/org/app/pull/7', head: { ref: 'fix' }, base: { ref: 'main' }, created_at: '2026-12-01T08:00:00Z', updated_at: updatedAt, closed_at: null });
    const github: GitHub = {
      rest: async <T>(p: string) => {
        if (!p.includes('/pulls')) return { full_name: p.slice(7), permissions: { pull: p === '/repos/org/app' } } as T;
        return (p.includes('/pulls?') ? [pullJson()] : pullJson()) as T;
      },
      restPages: async <T>() => ({ items: timeline as T[], complete: true }),
      graphql: async () => { throw new Error('not used'); },
    };
    try {
      const settings = new SettingsStore(dir);
      await saveGitTrackerSettings(settings, { github: { pollMinutes: 5, token: 't', webhookToken: 'hook' }, repos: ['org/app'], bts: { kind: null,
        projectsV2: { ownerType: 'user', owner: '', number: null, repository: '' }, testrail: { url: '', user: '' }, jira: { url: '', email: '', project: '' } } });
      const runs = new RunStore(database.db), store = new GitTrackerStore(database.db);
      const sync = new GitTrackerSync({ store, settings, runs, client: () => github });
      const app = await buildApp({ hosts: ['ct.test'], devOrigins: [], dist: tmpdir(), logs: new PgLogStore(database.db), logSources: () => [], logToken: () => undefined, runs,
        db: async () => ({ configured: true, connected: true, logStore: 'postgres', message: '' }), features: [], projects: async () => ({}),
        routes: [(scope, { sameOrigin }) => gitTrackerRoutes(scope, { settings, store, sync, runs, sameOrigin, client: () => github })] });
      const same = { host: 'ct.test', origin: 'http://ct.test' };
      const req = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = same) =>
        app.inject({ method, url, headers: { ...headers, ...(payload ? { 'content-type': 'application/json' } : {}) }, ...(payload ? { payload: JSON.stringify(payload) } : {}) });
      try {
        assert.equal((await req('POST', '/api/git-tracker/sync', undefined, { host: 'ct.test', origin: 'https://evil.test' })).statusCode, 403);
        assert.equal((await req('POST', '/api/git-tracker/repositories/org/app/sync')).statusCode, 200);
        const doc = (await req('GET', '/api/git-tracker/pulls/org/app/7')).json();
        assert.deepEqual([doc.pull.title, doc.pull.state, doc.items.map((i: { body: string }) => i.body)], ['결제 수정', 'open', ['첫 의견', '승인']]);
        assert.equal((await req('GET', '/api/runs?feature=git-tracker')).json().runs[0].status, 'succeeded');

        // GitHub edits the first comment and deletes the review: the archive keeps both, with the earlier text as a version.
        updatedAt = '2026-12-02T10:00:00Z';
        timeline = [{ event: 'commented', id: 1, user: { login: 'kim' }, body: '첫 의견(수정)', created_at: '2026-12-01T09:00:00Z' }];
        await req('POST', '/api/git-tracker/sync');
        const again = (await req('GET', '/api/git-tracker/pulls/org/app/7')).json();
        assert.deepEqual(again.items.map((i: { body: string; versions: number }) => `${i.body}/${i.versions}`), ['첫 의견(수정)/1', '승인/0']);
        const versions = await req('GET', `/api/git-tracker/pulls/org/app/7/versions?itemId=${again.items[0].id}`);
        assert.equal(versions.json()[0].body, '첫 의견');
        assert.deepEqual((await req('GET', '/api/git-tracker/pulls/org/app/7/versions')).json(), []);

        // My comment between the two GitHub items, edited, and a memo.
        const mine = await req('POST', '/api/git-tracker/pulls/org/app/7/comments', { body: '여기서 회귀 확인', anchorAt: '2026-12-01T09:00:00.000Z' });
        assert.equal(mine.statusCode, 201);
        assert.equal((await req('PATCH', `/api/git-tracker/comments/${mine.json().id}`, { body: '회귀 없음' })).json().body, '회귀 없음');
        assert.equal((await req('PUT', '/api/git-tracker/pulls/org/app/7/memo', { body: '범위: 결제' })).statusCode, 200);
        const withMine = (await req('GET', '/api/git-tracker/pulls/org/app/7')).json();
        assert.deepEqual([withMine.comments.length, withMine.memo], [1, '범위: 결제']);
        assert.deepEqual((await req('GET', '/api/git-tracker/pulls')).json().pulls.map((p: { comments: number; memo: boolean }) => [p.comments, p.memo]), [[1, true]]);
        assert.equal((await req('DELETE', `/api/git-tracker/comments/${mine.json().id}`)).statusCode, 204);
        assert.equal((await req('GET', '/api/git-tracker/pulls/org/app/9')).statusCode, 404);

        // The push signal: machine only, Bearer webhook token, accessible repositories only.
        const signal = (headers: Record<string, string>, body = { repository: 'org/app', number: 7 }) => req('POST', '/api/git-tracker/events', body, { host: 'ct.test', ...headers });
        assert.equal((await signal({ authorization: 'Bearer wrong' })).statusCode, 401);
        assert.equal((await signal({ authorization: 'Bearer hook', origin: 'http://ct.test' })).statusCode, 403);
        assert.equal((await signal({ authorization: 'Bearer hook' }, { repository: 'org/other', number: 1 })).statusCode, 404);
        assert.equal((await signal({ authorization: 'Bearer hook' })).statusCode, 202);
        await sync.idle(); // the signal's read finishes before the test ends

        // Settings: secrets are never returned.
        const shown = (await req('GET', '/api/settings/git-tracker')).json();
        assert.deepEqual([shown.github.tokenSet, JSON.stringify(shown).includes('"t"')], [true, false]);
        assert.equal((await req('POST', '/api/git-tracker/projects')).statusCode, 400); // BTS not set to ProjectsV2
      } finally { await app.close(); await sync.stop(); }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

test('reads of one pull request apply in order; a late old snapshot, a failing repository and a cut timeline are handled', { skip }, async () => {
  await fresh(async database => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ct-pr-'));
    try {
      const settings = new SettingsStore(dir);
      await saveGitTrackerSettings(settings, { github: { pollMinutes: 5, token: 't' }, repos: ['org/bad', 'org/app'], bts: { kind: null,
        projectsV2: { ownerType: 'user', owner: '', number: null, repository: '' }, testrail: { url: '', user: '' }, jira: { url: '', email: '', project: '' } } });
      const store = new GitTrackerStore(database.db);
      const base = { node_id: 'PR_1', number: 7, draft: false, merged_at: null, user: { login: 'park' }, html_url: 'u', head: { ref: 'fix' }, base: { ref: 'main' }, created_at: '2026-12-01T08:00:00Z' };
      const snapshots = [
        { ...base, title: '옛 제목', state: 'open', body: '옛 설명', updated_at: '2026-12-01T10:00:00Z', closed_at: null }, // slow, older
        { ...base, title: '새 제목', state: 'closed', body: '새 설명', updated_at: '2026-12-01T11:00:00Z', closed_at: '2026-12-01T11:00:00Z' }, // fast, newer
      ];
      let call = 0;
      const github: GitHub = {
        rest: async <T>(p: string) => {
          if (!p.includes('/pulls')) return { full_name: p.slice(7), permissions: { pull: true } } as T;
          if (p.startsWith('/repos/org/bad') && call === 0) return [] as T;
          if (p.startsWith('/repos/org/bad')) throw new Error('GitHub 404: Not Found');
          if (p.includes('/pulls?')) return [snapshots[1]] as T;
          const snapshot = snapshots[call++ % 2]!;
          if (snapshot === snapshots[0]) await new Promise(resolve => setTimeout(resolve, 150));
          return snapshot as T;
        },
        restPages: async <T>() => ({ items: [] as T[], complete: false }),
        graphql: async () => { throw new Error('not used'); },
      };
      const sync = new GitTrackerSync({ store, settings, runs: new RunStore(database.db), client: () => github });
      await sync.syncRepository('org/bad');
      await Promise.all([sync.syncOne('org/app', 7), sync.syncOne('org/app', 7)]); // the older read is first and slower
      let doc = await store.document('org/app', 7);
      assert.deepEqual([doc.pull.state, doc.pull.title, doc.pull.descriptionVersions, doc.pull.timelineComplete], ['closed', '새 제목', 1, false]);
      // An old snapshot arriving after the archive is newer changes nothing.
      assert.deepEqual(await store.savePull('org/app', snapshots[0] as never, []), { added: 0, changed: 0, stale: true });
      doc = await store.document('org/app', 7);
      assert.equal(doc.pull.state, 'closed');
      // The failing first repository does not stop the second.
      await sync.syncRepository('org/app');
      await sync.syncAll();
      const status = sync.status();
      assert.deepEqual([status.errors.length, status.errors[0]!.startsWith('org/bad'), status.message], [1, true, '저장소 2개 중 1개 실패']);
      await sync.stop();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
