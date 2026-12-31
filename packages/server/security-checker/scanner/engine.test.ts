import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { GitHub } from '../../github.ts';
import { compare } from './advisories.ts';
import { execFileSync } from 'node:child_process';
import { readRun, saveRun } from './history.ts';
import type { ScriptRun, Step } from '@control-tower/shared/script-scan.ts';
import { scriptScan } from './engine.ts';

test('고정 커밋에서 실제 Gitleaks 검사, 중복 시작, 중단과 재조회', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const head = 'a'.repeat(40);
  const raw = Buffer.from('const token = "ghp_' + 'aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0uV1wX2' + '";');
  const sha = createHash('sha1').update('blob ' + raw.length + '\0').update(raw).digest('hex');
  let block = false;
  const client = { rest: async (url: string) => {
    if (url.includes('/branches/')) return { commit: { sha: head } };
    if (url.endsWith('/trees/' + head + '?recursive=1')) return { tree: [
      { mode: '100644', path: 'src/demo.ts', sha, size: raw.length },
      { mode: '120000', path: 'link', sha, size: 1 },
    ] };
    if (block) await new Promise(resolve => setTimeout(resolve, 80));
    return { encoding: 'base64', content: raw.toString('base64') };
  } } as unknown as GitHub;
  const request = (action: string, id?: string) => scriptScan(action === 'start' ? 'script-start' : action === 'stop' ? 'script-stop' : 'script-status', root, 'a', 1, 'team/demo', 'main', client, [], id);
  const wait = async () => {
    for (let n = 0; n < 300; n++) {
      const result = await request('status');
      if (result && result.state !== 'running') return result;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error('검사 시간 초과');
  };
  const initial = await request('start');
  assert.equal((await request('start'))?.id, initial?.id);
  const result = await wait();
  assert.equal(result.head, head);
  assert.equal(result.checked, 1);
  assert.equal(result.steps.find(step => step.tool === 'ESLint Security')?.state, 'done');
  assert.equal(result.excluded, 1);
  assert.equal(result.found, 1);
  assert.ok(!JSON.stringify(result).includes('ghp_'));
  block = true;
  const next = await request('start');
  await request('stop', next?.id);
  assert.equal((await wait()).state, 'cancelled');
  const list = await scriptScan('script-history', root, 'a', 1, 'team/demo', 'main', client, []);
  assert.ok(Array.isArray(list) && list.length === 2);
  const detail = await scriptScan('script-detail', root, 'a', 1, 'team/demo', 'main', client, [], result.id);
  assert.ok(detail && 'findings' in detail && detail.findings.length === 1);
  assert.ok(!JSON.stringify(detail).includes('ghp_'));
});

test('설치 버전별 공지 대조와 중복, 미확인 범위', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sc-advisory-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = 'package-lock.json';
  await writeFile(path.join(dir, file), JSON.stringify({ lockfileVersion: 3, packages: {
    'node_modules/demo': { version: '1.0.0' }, 'node_modules/a/node_modules/demo': { version: '3.0.0' },
  } }));
  const run: ScriptRun = { id: 'test', repo: 'demo', branch: 'main', head: 'a', time: '', state: 'running',
    files: [{ path: file, checked: [] }], steps: [], findings: [] };
  const step: Step = { tool: '공지', state: 'running' };
  const notice = { id: 'GHSA-test', cve: 'CVE-test', title: 'demo', date: '', level: 'high', url: '',
    packages: [{ ecosystem: 'npm', name: 'demo', range: '< 2.0.0', fix: '2.0.0' }] };
  await compare(run, dir, [{ name: 'GitHub', updated: '2026', stale: false, notices: [notice, notice,
    { ...notice, id: 'other', cve: null, packages: [{ ...notice.packages[0], range: null }] }] }], step);
  assert.equal(run.findings.length, 1);
  assert.equal(run.findings[0].installed, '1.0.0');
  assert.equal(run.findings[0].fix, '2.0.0');
  assert.equal(step.state, 'unsupported');
  assert.equal(run.feeds?.[0].count, 3);
});

test('로컬 커밋 고정, 미커밋 제외, 도구 오류와 중단 이력 복원', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=test', '-c',
    'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://github.com/team/demo.git');
  await mkdir(path.join(root, 'a/docs/sub'), { recursive: true });
  await mkdir(path.join(root, 'b/docs'), { recursive: true });
  await writeFile(path.join(root, 'a/docs/sub/file.ts'), 'const ignored = 1;');
  await writeFile(path.join(root, 'b/docs/file.ts'), 'const included = 1;');
  await writeFile(path.join(root, 'clean.ts'), 'export const value = 1;');
  await writeFile(path.join(root, 'broken.ts'), 'const x = ;');
  await writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {
    'node_modules/demo': { version: '1.0.0' },
  } }));
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const sha = git('rev-parse', 'HEAD');
  await writeFile(path.join(root, 'dirty.ts'), 'export const ignored = 1;');
  const client = { rest: async (url: string) => {
    assert.ok(url.includes('/branches/'));
    return { commit: { sha } };
  } } as unknown as GitHub;
  const check = (action: 'script-start' | 'script-status') => scriptScan(action, root, 'one', 1, 'team/demo', 'main', client, [root]);
  const folders = await scriptScan('script-folders', root, 'one', 1, 'team/demo', 'main', client, [root]);
  assert.ok(folders && 'folders' in folders && folders.folders.some(f => f.path === 'a/docs/sub' && f.count === 1));
  await assert.rejects(scriptScan('script-start', root, 'one', 1, 'team/demo', 'main', client, [root], undefined, false, undefined,
    { head: 'a'.repeat(40), excludedFolders: [] }));
  const first = await scriptScan('script-start', root, 'one', 1, 'team/demo', 'main', client, [root], undefined, false, undefined,
    { head: sha, excludedFolders: ['a/docs'] });
  const second = await check('script-start');
  assert.equal(first?.id, second?.id);
  let result = first;
  for (let i = 0; result?.state === 'running' && i < 400; i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
    result = await check('script-status');
  }
  assert.equal(result?.state, 'partial');
  assert.equal(result?.source, '로컬 Git');
  assert.equal(result?.total, 5);
  assert.equal(result?.checked, 4);
  assert.equal(result?.excluded, 1);
  assert.equal(result?.steps.find(s => s.tool === 'ESLint Security')?.state, 'failed');
  assert.equal(result?.steps.find(s => s.tool.startsWith('감사'))?.state, 'unsupported');
  const detail = await scriptScan('script-detail', root, 'one', 1, 'team/demo', 'main', client, [], result!.id);
  assert.ok(detail && 'files' in detail);
  assert.equal(detail.files.find(f => f.path === 'a/docs/sub/file.ts')?.excluded, '사용자 지정 제외 · a/docs');
  assert.ok(detail.files.find(f => f.path === 'b/docs/file.ts')?.checked.includes('ESLint Security'));
  assert.deepEqual(detail.files.find(f => f.path === 'broken.ts')?.checked, ['Gitleaks']);
  assert.equal(detail.findings[0].rule, 'parse-error');
  const interrupted = { ...detail, id: 'c'.repeat(36), state: 'running' as const };
  await saveRun(root, interrupted);
  assert.equal((await readRun(root, interrupted.id)).state, 'cancelled');
});
