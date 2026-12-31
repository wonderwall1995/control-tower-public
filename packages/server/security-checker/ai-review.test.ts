import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { QUESTIONS } from '@control-tower/shared/security-questions.ts';
import type { AiAnswer, ReviewHistory } from '@control-tower/shared/security-checker.ts';
import { gitHub } from '../github.ts';
import type { SettingsStore } from '../settings.ts';
import { combine, maskSecrets, prepare, readRun, runReview, type Agent } from './ai-review.ts';
import { securityCheckerRoutes } from './routes.ts';

const scanner = (() => { try { execFileSync('gitleaks', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const skip = scanner ? false : 'Gitleaks가 없어 전송 사본을 만들 수 없음';

type Change = Partial<AiAnswer>;
/** A model that answers every question; `change` overrides answers, `lines` limits how much of the diff it reads. */
function stream(diffLines: number, change: Record<string, Change> = {}, { lines = diffLines, file = 'change.diff' } = {}) {
  const answers = QUESTIONS.map(q => ({ id: q.id, verdict: '해당 없음', reason: '이유', searched: '범위', next: '', evidence: [], ...change[q.id] }));
  return [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: file } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', content: Array.from({ length: lines }, (_, i) => `${String(i + 1).padStart(6)}\ttext`).join('\n') }] } },
    { type: 'result', structured_output: { answers, extra: [] }, modelUsage: { 'claude-sonnet-x': {} }, total_cost_usd: 0.1 },
  ].map(e => JSON.stringify(e)).join('\n');
}

async function sample(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-ai-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' }).trim();
  const commit = async (files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) { await mkdir(path.dirname(path.join(root, name)), { recursive: true }); await writeFile(path.join(root, name), body); }
    git('add', '-f', '.'); git('commit', '-qm', 'change'); return git('rev-parse', 'HEAD');
  };
  git('init', '-q'); git('remote', 'add', 'origin', 'https://github.com/team/own.git');
  const base = await commit({ 'src/a.ts': 'const a = 1;\n' });
  const head = await commit({ 'src/a.ts': "const a = 2;\nconst url = 'postgres://me:hunter2@db/x';\n", 'CLAUDE.md': '지시', 'docs/plan.md': '문서', 'data/x.json': '{}', '.env': 'A=1', 'pnpm-lock.yaml': 'x: 1\n' });
  return { root, base, head, git, commit };
}

test('저장소 검토는 일부 파일만 읽으면 충족 판정을 보류한다', { skip }, async t => {
  const { root, head } = await sample(t);
  const agent: Agent = async prompt => {
    assert.match(prompt, /src\/src\/a.ts/);
    assert.doesNotMatch(prompt, /change.diff/);
    return stream(2, {}, { file: 'src/src/a.ts', lines: 1 });
  };
  const result = await runReview(root, { base: head, head }, agent, undefined, true);
  assert.equal(result.repository, true);
  assert.equal(result.sent.files, 1);
  assert.equal(result.runs[0].filesRead, 0);
  assert.ok(result.items.every(i => i.verdict === '미확인'));
});

test('접속 주소의 비밀번호만 가리고 실행 중에 만드는 값은 그대로 둔다', () => {
  const { text, count } = maskSecrets("a://u:secret@h b://u:${pw}@h https://h:8080/x@y 'c://u:p2@h'");
  assert.equal(count, 2);
  assert.equal(text, "a://u:<가린 값>@h b://u:${pw}@h https://h:8080/x@y 'c://u:<가린 값>@h'");
});

test('끝까지 읽지 않거나 인용이 다르면 AI의 판정을 인정하지 않는다', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'sc-run-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const src = path.join(root, 'src');
  await mkdir(path.join(src, 'lib'), { recursive: true });
  await writeFile(path.join(src, 'lib/a.ts'), 'one();\n  two( x );\n');
  const copy = { root, src, diffLines: 3 };
  const quote = (line: number, text: string, file = 'lib/a.ts') => ({ path: file, line, quote: text }) as AiAnswer['evidence'][number];
  const read = (change: Record<string, Change>, options = {}) => readRun(stream(3, change, options), copy, 1);
  const good = await read({ '1.2.4': { verdict: '충족', evidence: [quote(2, 'two( x );')] }, '1.2.5': { verdict: '조치 필요', evidence: [quote(1, 'two( x );')] },
    '1.3.2': { verdict: '충족', evidence: [quote(1, 'three()')] }, '2.2.2': { verdict: '충족', evidence: [] }, '3.2.2': { verdict: '충족', evidence: [quote(1, 'x', '../../outside')] } });
  const final = (run: typeof good, id: string) => { const a = run.answers.find(x => x.id === id)!; return [a.verdict, a.final, a.evidence[0]?.check]; };
  assert.equal(good.status, '완료');
  assert.deepEqual(final(good, '1.2.4'), ['충족', '충족', '일치']);
  assert.deepEqual(final(good, '1.2.5'), ['조치 필요', '미확인', '줄 번호 다름']);
  assert.deepEqual(final(good, '1.3.2'), ['충족', '미확인', '원문 없음']);
  assert.deepEqual(final(good, '2.2.2'), ['충족', '미확인', undefined]);
  assert.deepEqual(final(good, '3.2.2'), ['충족', '미확인', '파일 없음']);
  const partial = await read({ '1.2.4': { verdict: '조치 필요', evidence: [quote(1, 'one();')] } }, { lines: 2 });
  assert.equal(partial.diffRead, 2);
  assert.deepEqual(final(partial, '1.2.4').slice(0, 2), ['조치 필요', '조치 필요']);
  assert.deepEqual(final(partial, '1.2.5').slice(0, 2), ['해당 없음', '미확인']);
  assert.equal((await read({}, { file: path.join(root, '..', 'other.txt') })).problem, '사본 밖의 파일을 읽으려 함');
  assert.equal((await readRun('not json', copy, 1)).status, '실패');

  const clean = await read({});
  assert.ok(combine([clean, clean]).every(i => i.verdict === '해당 없음'));
  const split = combine([clean, await read({ '1.2.4': { verdict: '충족', evidence: [quote(1, 'one();')] } })]);
  assert.deepEqual(split[0], { id: '1.2.4', verdict: '미확인', why: '두 실행의 판정이 다름 · 해당 없음 / 충족' });
  assert.ok(combine([clean, { ...clean, answers: [] }]).every(i => i.verdict === '미확인'));
  assert.ok(combine([clean]).every(i => i.verdict === '미확인'));
});

test('사본에는 허용한 코드만 있고 비밀값이 있으면 보내지 않는다', { skip }, async t => {
  const { root, base, head, git, commit } = await sample(t);
  const work = await mkdtemp(path.join(tmpdir(), 'sc-copy-'));
  t.after(() => rm(work, { recursive: true, force: true, maxRetries: 3 }));
  const copy = await prepare(root, { base, head }, work);
  assert.deepEqual((await readdir(copy.src, { recursive: true })).map(f => f.replaceAll('\\', '/')).sort(), ['src', 'src/a.ts']);
  assert.deepEqual(copy.sent.skipped.sort(), ['.env', 'CLAUDE.md', 'data/x.json', 'docs/plan.md', 'pnpm-lock.yaml']);
  assert.equal(copy.sent.masked, 1);
  for (const file of ['change.diff', 'src/src/a.ts']) assert.ok(!(await readFile(path.join(copy.root, file), 'utf8')).includes('hunter2'));
  assert.equal(git('status', '--short'), '');

  // A stacked pull request: only what follows the earlier one is sent.
  const own = await commit({ 'src/own.ts': 'const own = 1;\n' });
  const stacked = await prepare(root, { base, head: own }, await mkdtemp(path.join(work, 'stack-')), head);
  assert.deepEqual(stacked.changed, ['src/own.ts']);
  assert.deepEqual([...stacked.added], ['src/own.ts:1']);

  let called = 0;
  const agent: Agent = async () => { called++; return ''; };
  const documents = await commit({ 'docs/plan.md': '문서 2' });
  await assert.rejects(runReview(root, { base: own, head: documents }, agent), /검토할 코드 변경이 없습니다/);
  await assert.rejects(runReview(root, { base, head: 'f'.repeat(40) }, agent), /git fetch/);
  const token = 'ghp_' + 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF3hJ5';
  const leaked = await commit({ 'src/b.ts': `const t = '${token}';\n` });
  await assert.rejects(runReview(root, { base: own, head: leaked }, agent), (e: Error) => /b\.ts:1/.test(e.message) && !e.message.includes(token));
  assert.equal(called, 0);
});

test('AI 검토는 미리 본 커밋과 Control Tower에만 실행하고, 결과와 사람의 확정을 따로 남긴다', { skip }, async t => {
  const { root, base, head } = await sample(t);
  const store = await mkdtemp(path.join(tmpdir(), 'sc-store-')), app = Fastify();
  t.after(async () => { await app.close(); await rm(store, { recursive: true, force: true }); });
  let latest = head, calls = 0, copy = '';
  let release = () => {};
  const gate = new Promise<void>(ok => { release = ok; });
  const agent: Agent = async (prompt, cwd) => {
    calls++; copy = cwd;
    await gate;
    if (prompt.includes('검토 대상 파일')) return stream(2, {}, { file: 'src/src/a.ts' });
    return stream(Number(/모두 (\d+)줄/.exec(prompt)![1]), { '13.3.1': { verdict: '조치 필요', evidence: [{ path: 'src/a.ts', line: 2, quote: '<가린 값>@db/x' } as AiAnswer['evidence'][number]] } });
  };
  const client = gitHub('fixture', async input => {
    const url = new URL(String(input)).pathname, repo = url.includes('other') ? 'team/other' : 'team/own';
    if (url === '/user/repos') return Response.json([{ full_name: 'team/own' }, { full_name: 'team/other' }]);
    if (url.endsWith('/branches/main')) return Response.json({ commit: { sha: latest } });
    if (url.endsWith('/pulls/5')) return Response.json({ base: { sha: base }, head: { sha: latest }, changed_files: 1 });
    return Response.json({ id: repo === 'team/own' ? 1 : 2, full_name: repo, default_branch: 'main', permissions: { pull: true } });
  });
  const settings = { read: async () => ({ value: { accounts: [{ login: 't', id: 'one' }] }, secrets: { one: 'f' } }) } as unknown as SettingsStore;
  await securityCheckerRoutes(app, { settings, sameOrigin: () => true, reviewRoot: store, client: () => client, ownCheckout: root, agent });
  const post = async (action: string, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/security-checker/' + action, payload: { account: 'one', repo: 'team/own', number: 5, ...extra } });
    return { status: r.statusCode, body: r.json() };
  };
  await post('repositories');
  assert.match((await post('ai-preview', { repo: 'team/other' })).body.error, /Control Tower 저장소만/);
  assert.match((await post('ai-review', { repo: 'team/other', head })).body.error, /Control Tower 저장소만/);
  const preview = await post('ai-preview');
  assert.deepEqual([preview.body.head, preview.body.sent.changed, preview.body.sent.masked], [head, 1, 1]);
  assert.equal((await post('ai-review')).status, 400);
  assert.equal((await post('ai-review', { head: base })).status, 409);
  assert.equal(calls, 0);

  const first = post('ai-review', { head });
  while (calls < 2) await new Promise(r => setTimeout(r, 20));
  assert.match((await post('ai-review', { head })).body.error, /이미 실행 중/);
  release();
  const history = (await first).body as ReviewHistory;
  assert.equal(calls, 2);
  assert.equal(existsSync(copy), false);
  const review = history.ai[0]!;
  // The same code and questions carry the same fingerprint, so the page can say it was already paid for.
  assert.equal(review.prompt, preview.body.prompt);
  assert.equal((await post('ai-preview')).body.prompt, preview.body.prompt);
  assert.equal(review.items.find(i => i.id === '13.3.1')!.origin, 'change');
  assert.equal(review.items.find(i => i.id === '13.3.1')!.verdict, '조치 필요');
  assert.ok(!JSON.stringify(history).includes('hunter2'));

  const confirm = { review: review.id, question: '13.3.1', verdict: '해당 없음', note: '개발용 값' };
  const after = (await post('confirm', confirm)).body as ReviewHistory;
  assert.deepEqual(after.confirmations.map(c => [c.question, c.verdict]), [['13.3.1', '해당 없음']]);
  assert.deepEqual(after.ai[0], review);
  assert.equal((await post('confirm', { ...confirm, question: '9.9.9' })).status, 400);
  const repoPreview = await post('repo-preview');
  assert.equal(repoPreview.body.head, head);
  assert.equal(calls, 2);
  assert.equal((await post('repo-review', { head: base })).status, 409);
  const repoScan = await post('repo-review', { head });
  assert.equal(repoScan.body.ai[0].runs[0].filesRead, 1);
  assert.equal(calls, 4);
  assert.equal((await post('repo-history')).body.ai[0].id, repoScan.body.ai[0].id);
  assert.equal((await post('history')).body.ai.length, 1);
  latest = base;
  assert.equal((await post('confirm', confirm)).status, 409);
});
