import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectProject, parseTask, parseVerification } from './collector.ts';

test('task status preserves waiting/completed states and missing fields', () => {
  assert.equal(parseTask('# REQ-0021: 검증\n\n- 상태: 대기(티켓)\n', 21).status, '대기(티켓)');
  assert.equal(parseTask('# 완료 작업\n- 상태: 완료 (1단계)', 1).status, '완료 (1단계)');
  assert.equal(parseTask('', 2).status, '미기록');
});
test('malformed verification is rejected rather than converted into a pass', () => {
  for (const raw of ['null', '{}', '{bad', '{"schema_version":1,"checks":[null]}']) assert.throws(() => parseVerification(raw));
  assert.equal(parseVerification('{"schema_version":1,"checks":[{"name":"security","result":"failed"}]}').checks[0].result, 'failed');
});
test('collection preserves Git and partial failures without mutating the target', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'control-tower-'));
  const project = path.join(root, 'test-architect');
  try {
    await mkdir(path.join(project, 'docs/ai/tasks/REQ-0001'), { recursive: true });
    await mkdir(path.join(project, 'docs/ai/tasks/REQ-0002'));
    await writeFile(path.join(project, 'docs/ai/tasks/REQ-0001/README.md'), '# 작업\n- 상태: 진행 중');
    const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { windowsHide: true, stdio: 'pipe' }).toString();
    git('init'); git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');
    await writeFile(path.join(project, 'new.txt'), 'untracked');
    const before = git('status', '--porcelain');
    const result = await collectProject('test-architect', root);
    assert.equal(result.changed, 1);
    assert.equal(result.tasks[0].title, '작업');
    assert.equal(result.verification, null);
    assert.equal(result.issues.length, 2);
    assert.equal(git('status', '--porcelain'), before);
    await assert.rejects(collectProject('../outside', root));
    const missing = await collectProject('api-factory', root);
    assert.equal(missing.head, null);
    assert.equal(missing.issues.length, 3);
  } finally { await rm(root, { recursive: true, force: true }); }
});
