import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitHub } from '../github.ts';
import type { LocalEvidence, LocalRecord } from '@control-tower/shared/security-checker.ts';
import { contentTree, localEvidence } from './local-evidence.ts';
import { assessJobs, readJobs, snapshot } from './requirements.ts';

const binding = { name: 'Security', app: 7 };
const job = { ...binding, outcome: 'success', id: 21 };
test('같은 커밋과 앱의 명시적으로 연결된 단일 검사만 판정한다', async () => {
  const assess = (checks: typeof job[], checksComplete = true) =>
    assessJobs({ checks, checksComplete }, { static: binding }, 'head').items[0].verdict;
  assert.equal(assess([job]), '충족');
  assert.equal(assess([{ ...job, outcome: 'failure' }]), '조치 필요');
  assert.equal(assess([{ ...job, outcome: 'cancelled' }]), '미확인');
  assert.equal(assess([{ ...job, name: 'build' }]), '미확인');
  assert.equal(assess([{ ...job, app: 8 }]), '미확인');
  assert.equal(assess([job, job]), '미확인');
  assert.equal(assess([job], false), '미확인');
  const api = gitHub('fixture', async () => Response.json({ total_count: 1, check_runs: [
    { ...job, head_sha: 'previous', status: 'completed', conclusion: 'success', app: { id: 7 } },
  ] }));
  const mismatch = await readJobs(api, '/repos/demo/sample', 'next');
  assert.equal(mismatch.checksComplete, false);
  assert.deepEqual(mismatch.checks, []);
});

test('동시 재점검은 직전 요약만 순서대로 비교하고 저장소를 구분한다', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = assessJobs({ checks: [job], checksComplete: true }, { static: binding }, 'first');
  const second = assessJobs({ checks: [], checksComplete: false }, {}, 'second');
  const [empty, previous] = await Promise.all([snapshot(root, 1, first), snapshot(root, 1, second)]);
  assert.equal(empty, undefined);
  assert.equal(previous?.commit, 'first');
  assert.equal((await snapshot(root, 1, first))?.commit, 'second');
  assert.equal(await snapshot(root, 2, first), undefined);
  assert.equal((await readdir(path.join(root, '1', 'repository'))).length, 3);
  await mkdir(path.join(root, '3'));
  await writeFile(path.join(root, '3', 'repository.json'), JSON.stringify(first));
  assert.equal((await snapshot(root, 3, second))?.commit, 'first');
});

test('GitHub 검사 없음, 조회 불가, 미연결과 커밋 누락을 구별한다', () => {
  const empty = { checks: [], checksComplete: true };
  assert.match(assessJobs(empty, {}, 'head').items[0].evidence, /0건/);
  assert.match(assessJobs({ ...empty, checksComplete: false }, {}, 'head').items[0].evidence, /조회 실패/);
  assert.match(assessJobs({ ...empty, checks: [job] }, {}, 'head').items[0].evidence, /미연결/);
  assert.equal(assessJobs({ ...empty, checks: [job] }, { static: binding }).items[0].verdict, '미확인');
});

const record = (change: Partial<LocalRecord> = {}): LocalRecord => ({ folder: 'work', time: new Date().toISOString(), match: 'same', security: 'passed', audit: 'passed', ...change });
const local = (...records: LocalRecord[]): LocalEvidence => ({ state: 'compared', records });

test('로컬 기록은 내용이 같을 때만 근거가 되고 GitHub 검사를 덮지 않는다', () => {
  const none = { checks: [], checksComplete: true };
  const verdicts = (evidence: LocalEvidence, jobs: Parameters<typeof assessJobs>[0] = none, bindings = {}) =>
    assessJobs(jobs, bindings, 'head', evidence).items.map(i => i.verdict);
  assert.deepEqual(verdicts(local(record())), ['충족', '충족', '충족']);
  for (const match of ['head-only', 'other', 'unknown'] as const) assert.deepEqual(verdicts(local(record({ match }))), ['미확인', '미확인', '미확인']);
  assert.deepEqual(verdicts(local(record({ security: 'incomplete' }))), ['미확인', '미확인', '미확인']);
  assert.deepEqual(verdicts(local(record({ security: 'failed' }))), ['조치 필요', '조치 필요', '조치 필요']);
  assert.deepEqual(verdicts(local(record({ audit: 'failed' }))), ['충족', '조치 필요', '충족']);
  assert.deepEqual(verdicts(local(record({ time: '2020-01-01T00:00:00.000Z' }))), ['충족', '미확인', '충족']);
  const old = local(record({ time: new Date(Date.now() - 10 * 86400000).toISOString() }));
  assert.deepEqual([5, 30].map(days => assessJobs(none, {}, 'head', old, days).items[1].verdict), ['미확인', '충족']);
  // 연결한 검사가 취소, 실패, 중복이거나 조회되지 않으면 로컬 통과로 바꾸지 않는다.
  for (const [checks, complete, expected] of [[[{ ...job, outcome: 'cancelled' }], true, '미확인'], [[{ ...job, outcome: 'failure' }], true, '조치 필요'],
    [[job, job], true, '미확인'], [[], false, '미확인'], [[{ ...job, outcome: 'failure' }], false, '조치 필요']] as const) {
    assert.equal(verdicts(local(record()), { checks: [...checks], checksComplete: complete }, { static: binding })[0], expected);
  }
  assert.match(assessJobs(none, {}, 'head', { state: 'commit-missing', records: [] }).items[0].next, /git fetch/);
});

test('커밋 전에 만든 검사 기록을 HEAD가 아니라 내용으로 찾는다', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();
  const commit = async (text: string) => { await writeFile(path.join(root, 'a.txt'), text); git('add', 'a.txt'); git('commit', '-qm', text); return git('rev-parse', 'HEAD'); };
  git('init', '-q'); git('remote', 'add', 'origin', 'https://github.com/Team/Sample.git');
  const first = await commit('one'), second = await commit('two');
  await mkdir(path.join(root, 'docs/ai'), { recursive: true });
  const write = (change: object = {}) => contentTree(root, second).then(content_tree => writeFile(path.join(root, 'docs/ai/verification.json'), JSON.stringify({
    schema_version: 1, time_utc: '2026-12-27T00:00:00+00:00', head: first, content_tree,
    content_tree_excludes: ['docs/ai/handoff.md', 'docs/ai/verification.json', 'docs/ai/tasks'],
    checks: [{ name: 'required security scans', result: 'passed', exit_code: 0 }, { name: 'dependency audit', result: 'failed', exit_code: 1 }], ...change })));
  const objects = git('count-objects');
  await write();
  const read = async (sha: string, repo = 'team/sample') => localEvidence([root], repo, sha);
  assert.deepEqual((await read(second)).records.map(r => [r.match, r.security, r.audit]), [['same', 'passed', 'failed']]);
  assert.equal((await read(first)).records[0].match, 'head-only');
  assert.equal(git('count-objects'), objects);
  assert.equal((await read('f'.repeat(40))).state, 'commit-missing');
  assert.equal((await read(second, 'team/other')).state, 'no-checkout');
  await write({ content_tree_excludes: ['.'] });
  assert.equal((await read(second)).records[0].match, 'unknown');
  await writeFile(path.join(root, 'docs/ai/verification.json'), '{');
  assert.deepEqual((await read(second)).records, []);
});
