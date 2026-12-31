// Includes the reproductions of the REQ-0054 review (codex-findings.md), by number.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cleanRequirement, isHidden, sanitize } from './sanitize.ts';
import { readResults, scrub, target, type TestCase } from './sandbox.ts';
import { forbidden, generate, runsCommit, summarize, testApiNotes, type Worker } from './worker.ts';

async function repository() {
  const dir = await mkdtemp(path.join(tmpdir(), 'worker-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@example.invalid'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
  await writeFile(path.join(dir, 'app.ts'), 'one\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  const before = git('rev-parse', 'HEAD');
  await mkdir(path.join(dir, 'tests')); await mkdir(path.join(dir, 'src', '__test__'), { recursive: true }); await mkdir(path.join(dir, 'demo'));
  for (const [file, text] of [['app.ts', 'two\n'], ['tests/dev.ts', 'DEVTEST'], ['src/__test__/a.ts', 'DEVTEST'], ['src/a.spec.ts', 'DEVTEST'], ['CLAUDE.md', 'DEVTEST'],
    ['demo/run.ts', "import { test } from '@playwright/test'; // DEVTEST"]]) await writeFile(path.join(dir, file!), text!);
  git('add', '-A'); git('commit', '-qm', 'two');
  return { dir, before, after: git('rev-parse', 'HEAD') };
}

const list = async (dir: string) => (await readdir(dir, { recursive: true })).map(f => String(f).replaceAll('\\', '/')).sort();
const cases = (...status: ('pass' | 'fail')[]): TestCase[] => status.map((s, i) => ({ file: 'POST_a.test.mjs', name: i ? 'y [요구]' : 'x [추정]', status: s }));
// A multi-line assertion: only its second line holds the expected value.
const ORIGINAL = 'assert.equal(\n  r.status, 401,\n)';

async function run(over: { fix?: string; setupFix?: string; rerun?: () => TestCase[]; writable?: boolean; env?: { apiUrl?: string; dbUrl?: string } } = {}) {
  const repo = await repository();
  const out = path.join(await mkdtemp(path.join(tmpdir(), 'worker-out-')), 'item');
  const seen: string[][] = [];
  let calls = 0, runs = 0, dbGiven: string | undefined;
  const original = ORIGINAL;
  const worker: Worker = {
    agent: async (_prompt, cwd) => {
      seen.push(await list(cwd));
      if (calls === 0) {
        assert.ok(!(await readFile(path.join(cwd, 'change.diff'), 'utf8')).includes('DEVTEST'));
        await writeFile(path.join(cwd, 'contract.md'), 'POST /a');
      } else if (calls === 1) {
        await writeFile(path.join(cwd, 'tests', 'POST_a.test.mjs'), original);
        await writeFile(path.join(cwd, 'tests', '_setup.mjs'), 'old');
      } else {
        if (over.fix) await writeFile(path.join(cwd, 'tests', 'POST_a.test.mjs'), over.fix);
        await writeFile(path.join(cwd, 'tests', '_setup.mjs'), over.setupFix ?? 'new');
      }
      calls++;
    },
    runner: async (_dir, env) => { dbGiven = env.dbUrl; return { cases: ++runs === 1 ? cases('fail', 'fail') : (over.rerun ?? (() => cases('pass', 'fail')))(), log: 'postgres://u:secret@h/db', complete: true }; },
    schema: async () => 'create table a();', writable: async () => over.writable ?? false, version: async () => false,
  };
  const options = { repo: repo.dir, before: repo.before, after: repo.after, out, requirements: 'req', env: over.env ?? { apiUrl: 'http://x', dbUrl: 'postgres://x' }, worker, progress: async () => {} };
  const result = await generate(options);
  const test_ = () => readFile(path.join(out, 'tests', 'POST_a.test.mjs'), 'utf8');
  return { result, out, seen, calls, dbGiven, test: test_, original, options, after: repo.after };
}

test('the writer never gets the source, and developer tests never get to either agent', async () => {
  const { seen, out, result, after } = await run();
  // Folders that held only developer tests are left empty.
  assert.deepEqual(seen[0], ['change.diff', 'src', 'src/app.ts', 'src/demo', 'src/src']);
  assert.deepEqual(seen[1], ['contract.md', 'db-schema.sql', 'requirements.md', 'tests']);
  assert.ok(!existsSync(path.join(out, 'src')));
  assert.match(await readFile(path.join(out, 'excluded.txt'), 'utf8'), /demo\/run\.ts/);
  assert.deepEqual([result.passed, result.failed, result.check, result.rounds, result.commit, result.commitConfirmed], [1, 1, 0, 1, after, false]);
  assert.ok(!(await readFile(path.join(out, 'run.log'), 'utf8')).includes('secret'));
});

test('recheck 2: a fix that touches a test file, even one line of a multi-line assertion, is not applied', async () => {
  const r = await run({ fix: ORIGINAL.replace('401', '200') });
  assert.equal(await r.test(), r.original);
  assert.match(await readFile(path.join(r.out, 'proposed-fix', 'POST_a.test.mjs'), 'utf8'), /200/);
  assert.deepEqual([r.result.rounds, r.result.failed, r.result.check], [0, 1, 1]);
  assert.match(r.result.warnings!.join(), /준비 코드 밖/);
});

test('review 6: when the second run fails, the first tests and results stand', async () => {
  const r = await run({ rerun: () => { throw new Error('boom'); } });
  assert.equal(await r.test(), r.original);
  assert.deepEqual([r.result.ran, r.result.rounds, r.result.failed], [true, 0, 1]);
});

test('a database account that can write is not handed to generated code', async () => {
  const r = await run({ writable: true });
  assert.equal(r.dbGiven, undefined);
  assert.match(r.result.warnings!.join(), /쓰기 권한/);
});

test('a second generation keeps the first under history/', async () => {
  const r = await run({ env: {} });
  let calls = 0;
  await generate({ ...r.options, worker: { ...r.options.worker, agent: async (_p, cwd) => {
    await writeFile(path.join(cwd, calls++ ? path.join('tests', 'GET_b.test.mjs') : 'contract.md'), 'x');
  } } });
  assert.deepEqual(await readdir(path.join(r.out, 'tests')), ['GET_b.test.mjs']);
  const [old] = await readdir(path.join(r.out, 'history'));
  assert.ok(existsSync(path.join(r.out, 'history', old!, 'tests', 'POST_a.test.mjs')));
});

test('review 5 and DEC-0052: counts come from what ran, assumed failures are to be checked, skips are not passes', () => {
  const mark = '@@m@@';
  const line = (name: string, over = {}) => mark + JSON.stringify({ name, file: '/runner/tests/GET_a.test.mjs', ok: true, skip: false, kind: '', code: 'ERR_ASSERTION', ...over });
  const out = [line('a'), line('b [추정]', { ok: false }), line('c [요구]', { ok: false }), line('d', { skip: true }), line('e', { ok: false, code: '', kind: 'testTimeoutFailure' }),
    line('/runner/tests/GET_a.test.mjs', { ok: false }), 'noise'].join('\n');
  const counts = (text: string) => { const { issues: _issues, ...rest } = summarize(readResults(text, mark)); return rest; };
  assert.deepEqual(counts(out), { passed: 1, failed: 1, check: 1, skipped: 1, broken: 2, assumed: 1 });
  assert.deepEqual(counts(''), { passed: 0, failed: 0, check: 0, skipped: 0, broken: 0, assumed: 0 });
  // recheck 1: only a failed status comparison is a wrong code; a balance of 450 against 400 stays a failure,
  // a setup error is not a verdict, and a code is never taken as required from a number somewhere in the requirements.
  const bad = (name: string, over = {}) => line(name, { ok: false, code: 'ERR_ASSERTION', expected: 400, actual: 422, status: true, ...over });
  assert.deepEqual(counts(bad('balance [스키마]', { actual: 450, status: false })), { passed: 0, failed: 1, check: 0, skipped: 0, broken: 0, assumed: 0 });
  assert.equal(counts(bad('code [QA공통]')).check, 1);
  assert.equal(counts(bad('code [요구]')).check, 1);
  assert.equal(counts(bad('accepted [QA공통]', { actual: 201 })).failed, 1);
  assert.equal(counts(line('setup [요구]', { ok: false, code: 'ERR_TEST_FAILURE' })).broken, 1);
  assert.equal(readResults(bad('x'), mark).complete, false);
  assert.equal(readResults(bad('x') + '\n' + mark + '{"done":true}', mark).complete, true);
});

test('recheck 3: only the current full commit confirms the server version', () => {
  const sha = 'a'.repeat(40), other = 'b'.repeat(40);
  assert.ok(runsCommit(JSON.stringify({ commit: sha }), sha));
  assert.ok(runsCommit(sha + '\n', sha));
  assert.ok(!runsCommit(JSON.stringify({ current: other, previous: sha }), sha));
  assert.ok(!runsCommit(JSON.stringify({ commit: sha.slice(0, 7) }), sha));
});

test('review 3: developer test files are hidden, contracts and product code are kept', async () => {
  for (const file of ['src/__test__/client.ts', 'client_test.go', 'client.stories.tsx', 'client.test.d.ts', 'a.test.ts', 'tests/a.ts', 'spec/models/a.rb', 'docs/testid-listup.md', 'sub/AGENTS.md']) assert.ok(isHidden(file), file);
  for (const file of ['specs/openapi.yaml', 'src/testId.ts', 'src/test-run-routes.ts', 'docs/spec.md', 'api.schema.json']) assert.ok(!isHidden(file), file);
  const dir = await mkdtemp(path.join(tmpdir(), 'sanitize-'));
  await mkdir(path.join(dir, 'specs'));
  await writeFile(path.join(dir, 'specs', 'openapi.yaml'), 'x'); await writeFile(path.join(dir, 'specs', 'a_helper.rb'), 'x');
  await writeFile(path.join(dir, 'demo.ts'), "const { chromium } = require('playwright')");
  assert.deepEqual((await sanitize(dir)).sort(), ['demo.ts', 'specs/a_helper.rb']);
  const body = cleanRequirement('대출을 받는다.\n## 테스트 방법\n```ts\nexpect(x)\n```\n## 동작\n없는 상품은 400\n```ts\nit("x", () => {})\n```');
  assert.equal(body, '대출을 받는다.\n## 동작\n없는 상품은 400');
});

test('review 1: credentials are taken out of logs, and each address gets its own way out', async () => {
  assert.equal(scrub('postgres://u:p@h/db connect.sid=abc123; authorization: Bearer zzz'), '<DB 접속> connect.sid=<세션>; authorization: <가림>');
  const local = await target('http://localhost:4000/api', 'api-target');
  assert.deepEqual([local.url.toString(), local.upstream, local.port], ['http://api-target:4000/api', 'host.docker.internal', 4000]);
  const bare = await target('postgres://qa:pw@10.0.0.5/db', 'db-target');
  assert.deepEqual([bare.alias, bare.upstream, bare.port], ['db-target', '10.0.0.5', 5432]);
});

test('DEC-0054: only allowed test-only endpoints reach the writer, and a test calling another is found', () => {
  const listing = '## POST /api/demo/autoTransfers/run\n{date}\n## POST /api/testData/seed\nreset\n## GET /api/internal/clock\n';
  const allowed = ['POST /demo/autoTransfers/run'];
  const notes = testApiNotes(listing, allowed);
  assert.match(notes.allowed, /autoTransfers\/run/);
  assert.doesNotMatch(notes.allowed, /seed|clock/);
  assert.deepEqual(testApiNotes(listing, []).allowed, '');
  assert.deepEqual(forbidden("call('POST', '/demo/autoTransfers/run')", notes.paths, allowed), []);
  assert.deepEqual(forbidden("call('POST', `/testData/seed?x=${1}`); call('GET', '/internal/clock'); call('GET', '/loans')", notes.paths, allowed), ['/testData/seed', '/internal/clock']);
  assert.deepEqual(forbidden("call('POST', '/demo/autoTransfers/run')", notes.paths, []), ['/demo/autoTransfers/run']);
  // Comments that mention a test path, between quotes, are not calls.
  assert.deepEqual(forbidden("const a = 'x'\n// 허용된 API(POST /demo/autoTransfers/run)만 쓴다. test 계정\nimport t from 'node:test'", notes.paths, []), []);
});
