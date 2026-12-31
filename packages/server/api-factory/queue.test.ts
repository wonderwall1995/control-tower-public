import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { LogInput } from '@control-tower/shared/logs.ts';
import type { LogStore } from '../logs.ts';
import { mountApiFactory } from './api.ts';
import { FactoryError, FactoryQueue, redact, validateChange, validateMark } from './queue.ts';
import { buildObservationMap } from './observer-node/index.ts';
import { RecordStore } from './records/index.ts';
import { clonePath, listOpen, prepare } from './pulls.ts';
import type { GitHub } from '../github.ts';

const logged: LogInput[] = [];
const logs = { append: async (input: LogInput) => { logged.push(input); return { inserted: true, entry: {} as never }; }, query: async () => ({}) as never } as LogStore;

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'test'); git('config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(dir, 'schema.graphql'), 'type Query { a: Int }\n');
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(path.join(dir, 'schema.graphql'), 'type Query { a: Int b: String }\n');
  git('commit', '-qam', 'two');
  return { dir, base, head: git('rev-parse', 'HEAD') };
}

const change = (over: Record<string, unknown> = {}) => ({ source: 'github-app', deliveryId: 'd-1', repository: 'me/api', ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), ...over });

describe('validateChange', () => {
  test('accepts a merge signal and lowercases commits', () => {
    assert.equal(validateChange(change({ after: 'B'.repeat(40), prNumber: 3 })).after, 'b'.repeat(40));
  });
  for (const [name, over] of Object.entries({
    source: { source: 'evil' }, repository: { repository: '../x' }, before: { before: '--upload-pack=x' }, ref: { ref: '-x' },
    delivery: { deliveryId: 'a/b' }, pr: { prNumber: 0 }, title: { title: 'a\nb' },
  })) test(`rejects bad ${name}`, () => assert.throws(() => validateChange(change(over)), FactoryError));
});

describe('FactoryQueue', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'factory-'));
  const dir = path.join(root, '.local', 'api-factory');
  const queue = new FactoryQueue(dir, root, logs);
  const r = repo();

  test('same delivery is queued once', async () => {
    const first = await queue.enqueue(validateChange(change()));
    const again = await queue.enqueue(validateChange(change()));
    assert.equal(first.inserted, true); assert.equal(again.inserted, false); assert.equal(again.item.id, first.item.id);
    assert.equal((await queue.list()).length, 1);
    assert.equal(logged.at(-1)!.event, 'queue.received');
  });

  test('run without a registered target fails and can be retried', async () => {
    const [item] = await queue.list();
    const failed = await queue.run(item!.id);
    assert.equal(failed.status, 'failed'); assert.match(failed.message!, /targets\.json/);
    assert.equal(logged.at(-1)!.event, 'run.failed');
    await assert.rejects(queue.run('0'.repeat(24)), (e: FactoryError) => e.status === 404);
  });

  test('run analyzes the range and writes a Claude Code job spec', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/real': { repo: r.dir, target: 'real' } }));
    const { item } = await queue.enqueue(validateChange(change({ deliveryId: 'd-2', repository: 'me/real', before: r.base, after: r.head })));
    const done = await queue.run(item.id);
    assert.equal(done.status, 'ready', done.message);
    assert.ok(done.impact && done.impact.operations >= 1);
    assert.match(readFileSync(path.join(dir, 'jobs', `${item.id}.md`), 'utf8'), /--target real/);
    assert.ok(existsSync(path.join(dir, 'records.db')));
    await assert.rejects(queue.run(item.id), (e: FactoryError) => e.status === 409);
    const status = await queue.status(false);
    assert.deepEqual(status.counts, { queued: 0, running: 0, ready: 1, failed: 1 });
    assert.deepEqual(status.targets, ['me/real']);
  });
});

// Codex REQ-0017 review: interrupted runs, observed maps, profile name, local paths.
describe('FactoryQueue review fixes', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'factory-fix-'));
  const dir = path.join(root, '.local', 'api-factory');
  mkdirSync(dir, { recursive: true });

  test('a run left running by a stopped server is failed on recover and can run again', async () => {
    const queue = new FactoryQueue(dir, root, logs);
    const { item } = await queue.enqueue(validateChange(change({ deliveryId: 'stuck' })));
    writeFileSync(path.join(dir, 'queue', `${item.id}.json`), JSON.stringify({ ...item, status: 'running' }));
    const restarted = new FactoryQueue(dir, root, logs);
    assert.equal(await restarted.recover(), 1);
    assert.equal(logged.at(-1)!.event, 'run.interrupted');
    assert.equal((await restarted.run(item.id)).status, 'failed'); // not 409: it is runnable again
  });

  test('a missing local path is reported without absolute paths', async () => {
    writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/gone': { repo: path.join(root, 'nowhere'), target: 'gone' } }));
    const queue = new FactoryQueue(dir, root, logs);
    assert.deepEqual((await queue.status(true)).missingTargets, ['me/gone']);
    const { item } = await queue.enqueue(validateChange(change({ deliveryId: 'gone', repository: 'me/gone' })));
    const failed = await queue.run(item.id);
    assert.equal(failed.status, 'failed');
    assert.ok(!failed.message!.includes(root) && !failed.message!.includes(root.replaceAll('\\', '/')), failed.message);
  });

  test('git errors do not leak the repository path', async () => {
    const r = repo();
    writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/bad': { repo: r.dir, target: 'bad' } }));
    const queue = new FactoryQueue(dir, root, logs);
    const { item } = await queue.enqueue(validateChange(change({ deliveryId: 'bad', repository: 'me/bad' }))); // commits a…/b… do not exist
    const failed = await queue.run(item.id);
    assert.equal(failed.status, 'failed');
    assert.ok(!failed.message!.includes(r.dir) && !failed.message!.includes(r.dir.replaceAll('\\', '/')), failed.message);
    assert.ok(!logged.at(-1)!.message.includes(r.dir));
  });

  test('observed maps reach the analysis and the profile name is the target name', async () => {
    const r = repo();
    const dirOf = (...parts: string[]) => path.join(r.dir, ...parts);
    mkdirSync(dirOf('src'), { recursive: true });
    writeFileSync(dirOf('src', 'a.ts'), 'export const a = 1;\n');
    execFileSync('git', ['-C', r.dir, 'add', '-A']); execFileSync('git', ['-C', r.dir, 'commit', '-qm', 'a']);
    const base = execFileSync('git', ['-C', r.dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    writeFileSync(dirOf('src', 'a.ts'), 'export const a = 2;\n');
    execFileSync('git', ['-C', r.dir, 'commit', '-qam', 'change a']);
    const head = execFileSync('git', ['-C', r.dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const map = buildObservationMap([{ seq: 1, method: 'GET', path: '/api/a', status: 200, files: ['src/a.ts'] }]);
    writeFileSync(path.join(root, 'map.json'), JSON.stringify(map));
    writeFileSync(path.join(root, 'profile.json'), JSON.stringify({ name: 'demo-profile' }));
    writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/obs': { repo: r.dir, target: 'demo', profile: 'profile.json', observed: ['map.json'] } }));
    const queue = new FactoryQueue(dir, root, logs);
    const { item } = await queue.enqueue(validateChange(change({ deliveryId: 'obs', repository: 'me/obs', before: base, after: head })));
    const done = await queue.run(item.id);
    assert.equal(done.status, 'ready', done.message);
    assert.equal(done.impact!.operations, 1);
    const spec = readFileSync(path.join(dir, 'jobs', `${item.id}.md`), 'utf8');
    assert.match(spec, /map\.json/); assert.match(spec, /profile\.json/);
    // REQ-0027 review: the spec names the records DB and outputs of the chosen work folder, not a fixed .local/api-factory.
    const shown = (file: string) => { const rel = path.relative(root, file); return rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/'); };
    assert.ok(spec.includes(`--db ${shown(path.join(dir, 'records.db'))} `), spec);
    assert.ok(spec.includes(`- 산출 위치: \`${shown(path.join(dir, 'outputs', 'demo', item.id))}\``), spec);
    const store = RecordStore.open(path.join(dir, 'records.db'));
    try { assert.equal(store.getTarget('demo')!.name, 'demo-profile'); } finally { store.close(); }
  });
});

// Codex REQ-0017 2nd review: broken files, outside paths, map revision, existing target name.
describe('FactoryQueue second review fixes', () => {
  const fresh = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'factory-r2-'));
    const dir = path.join(root, '.local', 'api-factory');
    mkdirSync(path.join(dir, 'queue'), { recursive: true });
    return { root, dir, queue: new FactoryQueue(dir, root, logs) };
  };

  test('a truncated queue file is skipped and the other running item is still recovered', async () => {
    const { dir, queue } = fresh();
    const { item } = await queue.enqueue(validateChange(change({ deliveryId: 'ok-running' })));
    writeFileSync(path.join(dir, 'queue', `${item.id}.json`), JSON.stringify({ ...item, status: 'running' }));
    writeFileSync(path.join(dir, 'queue', `${'f'.repeat(24)}.json`), '{"id": "fff');
    const scan = await queue.scan();
    assert.deepEqual(scan.broken, [`${'f'.repeat(24)}.json`]);
    assert.equal(await queue.recover(), 1);
    assert.deepEqual((await queue.status(true)).brokenItems, [`${'f'.repeat(24)}.json`]);
    assert.equal(readFileSync(path.join(dir, 'queue', `${'f'.repeat(24)}.json`), 'utf8'), '{"id": "fff'); // left untouched
  });

  test('a malformed targets.json entry is reported and the other targets keep working', async () => {
    const { dir, queue } = fresh();
    const r = repo();
    writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/good': { repo: r.dir, target: 'good' }, 'me/norepo': { target: 'x' } }));
    const status = await queue.status(true);
    assert.deepEqual(status.targets, ['me/good']); assert.deepEqual(status.invalidTargets, ['me/norepo']);
    writeFileSync(path.join(dir, 'targets.json'), '{broken');
    assert.deepEqual((await queue.status(true)).invalidTargets, ['targets.json']);
  });

  test('an empty folder is not a repository', async () => {
    const { root, dir, queue } = fresh();
    mkdirSync(path.join(root, 'empty'));
    writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/empty': { repo: 'empty', target: 'e' } }));
    assert.deepEqual((await queue.status(true)).missingTargets, ['me/empty']);
  });

  test('missing profile or map outside every known folder leaves no absolute path', async () => {
    const { dir, queue } = fresh();
    const r = repo();
    const outside = mkdtempSync(path.join(tmpdir(), 'factory-outside-'));
    for (const [id, extra] of [['p', { profile: path.join(outside, 'nope.json') }], ['m', { observed: [path.join(outside, 'nope-map.json')] }]] as const) {
      writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/out': { repo: r.dir, target: 'out', ...extra } }));
      const { item } = await queue.enqueue(validateChange(change({ deliveryId: `out-${id}`, repository: 'me/out', before: r.base, after: r.head })));
      const failed = await queue.run(item.id);
      assert.equal(failed.status, 'failed');
      for (const text of [failed.message!, logged.at(-1)!.message]) assert.ok(!text.includes(outside) && !/[A-Za-z]:[\\/]/.test(text), text);
    }
  });

  test('redact hides unknown absolute paths too', () => {
    assert.equal(redact("ENOENT: open 'C:\\x\\y.json'", {}), "ENOENT: open '<경로>'");
    assert.equal(redact('open /var/lib/app/a.json failed', {}), 'open <경로> failed');
    assert.equal(redact('GET /api/a', {}), 'GET /api/a'); // a URL path with one segment stays
  });

  test('a map from another revision is flagged in the result and the job spec', async () => {
    const { root, dir, queue } = fresh();
    const r = repo();
    const map = { ...buildObservationMap([{ seq: 1, method: 'GET', path: '/api/a', status: 200, files: ['schema.graphql'] }]), rev: 'c'.repeat(40) };
    writeFileSync(path.join(root, 'old-map.json'), JSON.stringify(map));
    writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/rev': { repo: r.dir, target: 'rev', observed: ['old-map.json'] } }));
    const { item } = await queue.enqueue(validateChange(change({ deliveryId: 'rev', repository: 'me/rev', before: r.base, after: r.head })));
    const done = await queue.run(item.id);
    assert.equal(done.status, 'ready', done.message);
    assert.ok(done.warnings?.some(w => w.includes('cccccccccccc')), JSON.stringify(done.warnings));
    const spec = readFileSync(path.join(dir, 'jobs', `${item.id}.md`), 'utf8');
    assert.match(spec, /분석 범위: /); assert.match(spec, /기준 커밋 cccccccccccc/); assert.match(spec, /## 경고/);
  });

  test('an existing target name is kept: the run warns instead of failing or renaming', async () => {
    const { root, dir, queue } = fresh();
    const r = repo();
    const store = RecordStore.open(path.join(dir, 'records.db'));
    try { store.ensureTarget({ id: 'demo', name: 'demo' }); } finally { store.close(); }
    writeFileSync(path.join(root, 'profile.json'), JSON.stringify({ name: 'other-profile' }));
    writeFileSync(path.join(dir, 'targets.json'), JSON.stringify({ 'me/name': { repo: r.dir, target: 'demo', profile: 'profile.json' } }));
    const { item } = await queue.enqueue(validateChange(change({ deliveryId: 'name', repository: 'me/name', before: r.base, after: r.head })));
    const done = await queue.run(item.id);
    assert.equal(done.status, 'ready', done.message);
    assert.ok(done.warnings?.some(w => w.includes('other-profile')));
    const again = RecordStore.open(path.join(dir, 'records.db'));
    try { assert.equal(again.getTarget('demo')!.name, 'demo'); } finally { again.close(); }
  });
});

describe('HTTP', () => {
  let server: Server, base = '';
  const queue = new FactoryQueue(mkdtempSync(path.join(tmpdir(), 'factory-http-')), tmpdir(), logs);
  before(async () => {
    const handle = mountApiFactory({ queue, origins: [], ingestToken: async () => 'secret' });
    server = createServer((req, res) => void handle(req, res, new URL(req.url ?? '/', 'http://x')));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/api-factory`;
  });
  after(() => server.close());
  const post = (route: string, body: unknown, headers: Record<string, string>) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  test('events need the bearer token and refuse browsers', async () => {
    assert.equal((await post('/events', change(), {})).status, 401);
    assert.equal((await post('/events', change(), { authorization: 'Bearer secret', origin: 'http://evil' })).status, 403);
    assert.equal((await post('/events', change({ before: 'zz' }), { authorization: 'Bearer secret' })).status, 400);
    assert.equal((await post('/events', change(), { authorization: 'Bearer secret' })).status, 201);
    assert.equal((await post('/events', change(), { authorization: 'Bearer secret' })).status, 200);
  });

  test('run needs the session token', async () => {
    const { items } = await (await fetch(base + '/queue')).json() as { items: { id: string }[] };
    assert.equal((await post(`/queue/${items[0]!.id}/run`, {}, {})).status, 403);
    const { token } = await (await fetch(base + '/session')).json() as { token: string };
    const res = await post(`/queue/${items[0]!.id}/run`, {}, { 'x-api-factory-token': token });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { status: string }).status, 'failed');
    assert.equal(((await (await fetch(base + '/status')).json()) as { ingest: boolean }).ingest, true);
  });
});

// REQ-0053: manual run from pull requests, against a local repository standing in for GitHub.
describe('pull requests', () => {
  test('prepares each and merged changes in the factory clone, analysed without a configured target', async () => {
    const origin = repo();
    const git = (...args: string[]) => execFileSync('git', ['-C', origin.dir, ...args], { encoding: 'utf8' }).trim();
    for (const [n, file] of [[1, 'x.graphql'], [2, 'y.graphql']] as const) {
      git('checkout', '-q', '-b', `f${n}`, 'main');
      writeFileSync(path.join(origin.dir, file), `type X${n} { a: Int }\n`);
      git('add', '-A'); git('commit', '-qm', file);
      git('update-ref', `refs/pull/${n}/head`, 'HEAD');
    }
    git('checkout', '-q', 'main');
    const dir = mkdtempSync(path.join(tmpdir(), 'factory-work-'));
    const pulls = [1, 2].map(number => ({ number, title: `pr ${number}`, author: 'a', base: 'main', updatedAt: '' }));
    const input = { dir, repo: 'me/api', pulls, token: '', remote: origin.dir };
    const each = await prepare({ ...input, merged: false });
    assert.deepEqual(each.map(c => c.before), [origin.head, origin.head]);
    const [both] = await prepare({ ...input, merged: true });
    assert.equal((await prepare({ ...input, merged: true }))[0]!.deliveryId, both!.deliveryId);
    const [twin] = await prepare({ ...input, repo: 'other/api', merged: true });
    assert.notEqual(twin!.deliveryId, both!.deliveryId);
    const queue = new FactoryQueue(dir, dir, logs);
    const { item } = await queue.enqueue(validateChange(both));
    await assert.rejects(queue.enqueue(validateChange({ ...both, repository: 'other/api' })), FactoryError);
    const done = await queue.run(item.id);
    assert.equal(done.status, 'ready', done.message);
    assert.match(readFileSync(path.join(dir, 'jobs', `${item.id}.md`), 'utf8'), /me__api/);
    // Test writing runs on its own after the analysis, and its files can be read and cleared with the run.
    const worker = { agent: async (_p: string, cwd: string) => {
      if (existsSync(path.join(cwd, 'src'))) writeFileSync(path.join(cwd, 'contract.md'), 'c');
      else writeFileSync(path.join(cwd, 'tests', 'GET_a.test.mjs'), "test('a [요구]')");
    }, runner: async () => ({ cases: [], log: '', complete: true }), schema: async () => '', writable: async () => false, version: async () => false };
    // Canceling a generation leaves the item ready to be written again.
    const stuck = { ...worker, agent: (_p: string, _c: string, signal?: AbortSignal) => new Promise<void>((_ok, fail) => signal!.addEventListener('abort', () => fail(new Error('x')))) };
    await queue.startTests(item.id, { requirements: async () => 'r', env: {}, worker: stuck });
    await queue.cancel(item.id);
    await queue.idle();
    assert.equal((await queue.list()).find(i => i.id === item.id)!.tests!.message, '사람이 취소함');
    assert.equal((await queue.startTests(item.id, { requirements: async () => 'r', env: {}, worker })).tests!.state, 'writing');
    await assert.rejects(queue.reset(item.id), FactoryError);
    await queue.idle();
    assert.equal((await queue.list()).find(i => i.id === item.id)!.tests!.state, 'done');
    assert.equal((await queue.testFiles(item.id))[0]!.name, 'tests/GET_a.test.mjs');
    // Back to waiting counts as a restart, and it runs again.
    const back = await queue.reset(item.id);
    assert.deepEqual([back.status, back.restarts], ['queued', 1]);
    assert.equal((await queue.run(item.id)).restarts, 1);
    const marked = { repository: 'me/api', prNumber: 1, head: origin.head, title: 'a\nb', author: 'a', base: 'main' };
    await queue.setMark(validateMark({ ...marked, passed: true }));
    assert.equal((await queue.setMark(validateMark({ ...marked, passed: false }))).restarts, 1);
    assert.equal((await queue.marks())['me/api#1']!.title, 'a b');
    assert.throws(() => validateMark({ ...marked, repository: '../x', passed: true }), FactoryError);
    // Initialising lists first, then removes what the run made and its marks; the records database stays.
    assert.deepEqual(both!.members!.map(m => m.number), [1, 2]);
    const listed = await queue.clear([item.id], ['me/api#1'], true);
    assert.deepEqual(listed, { prs: ['me/api#1', 'me/api#2'], files: [`queue/${item.id}.json`, `reports/${item.id}.json`, `jobs/${item.id}.md`, `outputs/me__api/${item.id}`], marks: ['me/api#1'] });
    assert.ok(existsSync(path.join(dir, listed.files[0]!)));
    await queue.clear([item.id], ['me/api#1'], false);
    assert.ok(!listed.files.some(file => existsSync(path.join(dir, file))));
    assert.deepEqual([await queue.marks(), await queue.list()], [{}, []]);
    assert.ok(existsSync(path.join(dir, 'records.db')));
    await assert.rejects(queue.clear(['../../x'], [], false), FactoryError);
    assert.match(execFileSync('git', ['-C', clonePath(dir, 'me/api'), 'diff', '--name-only', both!.before, both!.after], { encoding: 'utf8' }), /x\.graphql\ny\.graphql/);
  });
});

describe('stacked pull requests', () => {
  test('depth follows target branches of the same repository only', async () => {
    const node = (number: number, headRefName: string, baseRefName: string, over = {}) => ({ number, title: 't', isDraft: false, updatedAt: '1', headRefOid: 'h', headRefName, baseRefName, isCrossRepository: false, author: null, ...over });
    const nodes = [node(1, 'f1', 'main'), node(2, 'f2', 'f1'), node(3, 'f3', 'f2'), node(4, 'main', 'main', { isCrossRepository: true }), node(5, 'f5', 'd'), node(6, 'd', 'main', { isDraft: true })];
    const github = { graphql: async () => ({ viewer: { repositories: { nodes: [{ nameWithOwner: 'o/a', isArchived: false, pullRequests: { nodes } }] } } }) } as unknown as GitHub;
    assert.deepEqual((await listOpen(github)).map(p => [p.number, p.depth, p.parent]), [[1, 1, undefined], [2, 2, 1], [3, 3, 2], [4, 1, undefined], [5, 2, 6]]);
  });

  test('a chosen stack merges onto the branch below it', async () => {
    const origin = repo();
    const git = (...args: string[]) => execFileSync('git', ['-C', origin.dir, ...args], { encoding: 'utf8' }).trim();
    for (const [n, from] of [[1, 'main'], [2, 'f1']] as const) {
      git('checkout', '-q', '-b', `f${n}`, from);
      writeFileSync(path.join(origin.dir, `s${n}.graphql`), `type S${n} { a: Int }\n`);
      git('add', '-A'); git('commit', '-qm', `s${n}`);
      git('update-ref', `refs/pull/${n}/head`, 'HEAD');
    }
    git('checkout', '-q', 'main');
    const dir = mkdtempSync(path.join(tmpdir(), 'factory-stack-'));
    const pulls = [{ number: 2, title: 'b', author: 'a', base: 'f1', branch: 'f2', updatedAt: '' }, { number: 1, title: 'a', author: 'a', base: 'main', branch: 'f1', updatedAt: '' }];
    const input = { dir, repo: 'me/api', pulls, token: '', remote: origin.dir };
    const [both] = await prepare({ ...input, merged: true });
    assert.equal(both!.before, origin.head);
    const [top] = await prepare({ ...input, pulls: [pulls[0]!], open: pulls, merged: true });
    assert.deepEqual([top!.members!.map(m => m.number), top!.included], [[2], [1]]);
    // Run one by one, the upper one shows only its own change.
    const [upper] = await prepare({ ...input, pulls: [pulls[0]!], merged: false });
    assert.equal(execFileSync('git', ['-C', clonePath(dir, 'me/api'), 'diff', '--name-only', upper!.before, upper!.after], { encoding: 'utf8' }).trim(), 's2.graphql');
  });
});
