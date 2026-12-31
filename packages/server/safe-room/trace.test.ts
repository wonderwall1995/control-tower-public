import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../tc/config.ts';
import { JsonStore } from '../tc/store.ts';
import { candidatesFor } from '../../shared/safe-room/trace.ts';
import { git } from './git.ts';
import { Vault } from './vault.ts';
import { changes, markdown } from '../../shared/safe-room/checklist.ts';
import { createTrace } from './trace.ts';

const text = '# 규칙\n- [x] FR-1 초안 충돌 보호 #qa\n- [ ] FR-2 검색 #qa\n- [ ] FR-3 복구';
const fields = { ID: 'SAVE-1', 동작: 'FR-1 초안 보존 #qa' };
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'ct-trace-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { provider: { type: 'file', path: 'sheet.json' }, headerRow: 1, idColumn: 'ID', axes: [],
    dataDir: 'data', sources: [{ key: 'aa', sheet: 'A' }, { key: 'bb', sheet: 'B' }] };
  const cfg = parseConfig(config, root);
  const store = new JsonStore(cfg.sources[0]!.dataDir);
  const other = new JsonStore(cfg.sources[1]!.dataDir);
  await store.write(fields.ID, fields);
  await store.write('SEARCH', { ID: 'SEARCH', 동작: '검색 #qa' });
  await other.write(fields.ID, { ID: fields.ID, 동작: '다른 문서' });
  const file = join(root, 'rule.md');
  await writeFile(file, text);
  const trace = createTrace(root);
  const call = (body: Record<string, unknown>) => trace(cfg, { path: 'rule.md', action: 'inspect', ...body });
  const report = await call({});
  const tc = report.cases.find(c => c.label.startsWith('aa') && c.id === fields.ID)!;
  const bind = { action: 'bind', line: 2, hash: report.hash, ...tc };
  return { root, cfg, store, other, file, call, report, bind, trace, config };
}

test('explicit IDs suggest, tags do not; a single edit affects only confirmed save, search stays valid', async t => {
  const { call, report, bind, file, store } = await fixture(t);
  assert.deepEqual(candidatesFor(report, report.passages[1]).map(c => c.id), ['SAVE-1']);
  assert.deepEqual(candidatesFor(report, report.passages[2]), []);
  const search = report.cases.find(c => c.id === 'SEARCH')!;
  const before = await store.readAll();
  await Promise.all([call(bind), call({ ...bind, line: 3, ...search })]);
  assert.deepEqual((await call({})).gaps.map(p => p.line), [4]);
  assert.equal(await readFile(file, 'utf8'), text);
  assert.deepEqual(await store.readAll(), before);
  await writeFile(file, text.replace('보호', '경고'));
  const r = await call({});
  assert.deepEqual(r.impacts.filter(i => i.reasons.length).map(i => i.id), ['SAVE-1']);
  assert.deepEqual(r.gaps.map(p => p.line), [2, 4]);
  const changed = r.impacts.find(i => i.id === fields.ID)!;
  assert.match(changed.current!.quote, /경고/);
  await assert.rejects(call(bind));
  const fixed = await call({ ...bind, hash: r.hash, uid: changed.uid });
  assert.equal(fixed.gaps.length, 1);
  assert.equal((await call({ action: 'remove', uid: fixed.impacts.find(i => i.id === fields.ID)!.uid })).impacts.length, 1);
});

test('reverse lookup is scoped to document and Suite even after reorder or removal', async t => {
  const { cfg, call, bind, report, store, other, root, config, trace } = await fixture(t);
  const [link] = (await call(bind)).impacts;
  const reverse = { action: 'reverse', scope: bind.scope, id: bind.id };
  cfg.sources.reverse();
  assert.equal((await call(reverse)).impacts[0]!.uid, link!.uid);
  assert.equal((await call({ ...reverse, scope: report.cases.find(c => c.label.startsWith('bb'))!.scope })).impacts.length, 0);
  const changed = parseConfig({ ...config, provider: { type: 'file', path: 'other.json' } }, root);
  assert.equal((await trace(changed, reverse)).impacts[0]!.available, false);
  assert.equal((await call({ action: 'locate', uid: link!.uid })).impacts[0]!.quote, 'FR-1 초안 충돌 보호 #qa');
  await store.delete(fields.ID);
  assert.match((await call({})).impacts[0]!.reasons.join(), /삭제/);
  await other.write(fields.ID, fields);
  assert.match((await call({})).impacts[0]!.reasons.join(), /이동 후보/);
});

test('definition changes, duplicate records and ambiguous passages fail closed; results and line shifts survive', async t => {
  const { store, file, call, bind } = await fixture(t);
  await call(bind);
  await store.write(fields.ID, { ...fields, 결과: 'PASS' });
  await writeFile(file, '\n' + text);
  assert.equal((await call({})).impacts[0]!.reasons.length, 0);
  await writeFile(file, text + '\n' + text.split('\n')[1]);
  assert.match((await call({})).impacts[0]!.reasons.join(), /중복/);
  await writeFile(file, text);
  await store.write(fields.ID, { ...fields, 동작: '변경' });
  await assert.rejects(call(bind));
  assert.match((await call({})).impacts[0]!.reasons.join(), /정의 변경/);
  await writeFile(join(store.tcsDir, 'copy.json'), JSON.stringify({ schemaVersion: 1, id: fields.ID, fields }));
  assert.match((await call({})).impacts[0]!.reasons.join(), /중복/);
  await assert.rejects(call({ path: '../rule.md' }));
});

test('moved passage needs review and corrupt registry cannot be silently replaced', async t => {
  const { root, call, bind, file } = await fixture(t);
  await call(bind);
  await assert.rejects(call(bind));
  await writeFile(file, text.replace('# 규칙', '# 새 절'));
  const moved = await call({});
  assert.match(moved.impacts[0]!.reasons.join(), /구절 이동/);
  assert.ok(moved.gaps.some(p => p.line === 2));
  const registry = join(root, '.local', 'safe-room', 'tc-links.json');
  await writeFile(registry, 'broken');
  await assert.rejects(call({ ...bind, hash: moved.hash }));
  assert.equal(await readFile(registry, 'utf8'), 'broken');
});

test('regeneration is deterministic, preserves notes, rejects stale input and restores previous revisions', async t => {
  const { root, call, bind, file, store } = await fixture(t);
  await git(root, ['init', '-q']);
  await call(bind);
  const preview = async (restore?: number) => (await call({ action: 'preview', hash: bind.hash, restore })).preview!;
  const save = async (token: string, memo: string, restore?: number) =>
    (await call({ action: 'saveDraft', token, hash: bind.hash, memo, restore })).preview!;
  const first = await preview();
  assert.deepEqual(await preview(), first);
  assert.equal(first.revision, 0);
  assert.match(markdown(first.next), /기대 결과 근거/);
  assert.match(markdown(first.next), /기록 없음/);
  assert.doesNotMatch(markdown(first.next), /PASS|다른 문서/);
  const memo = '검토자 메모\n## 제목과 기호 < > &\n';
  const one = await save(first.token, memo);
  assert.equal(one.revision, 1);
  await assert.rejects(save(first.token, '경합'));
  const second = await preview();
  assert.equal((await save(second.token, memo)).revision, 1);
  await store.write(fields.ID, { ...fields, 결과: 'PASS', '기대 결과': '409 <img src=x>' });
  await assert.rejects(save(second.token, 'stale'));
  const update = await preview();
  assert.equal(update.next.memo, memo);
  const delta = changes(update.saved, update.next);
  assert.equal(delta.length, 2);
  assert.ok(delta.some(d => d.key === 'gap:2' && !d.before && d.after?.includes('FR-1')));
  assert.ok(delta.some(d => d.before?.includes('회귀 계획') && d.after?.includes('재검토')));
  assert.match(markdown(update.next), /재검토/);
  assert.match(markdown(update.next), /기존 실행 기록 · 결과 · PASS/);
  assert.doesNotMatch(markdown(update.next), /<img/);
  assert.equal((await save(update.token, memo)).revision, 2);
  const undo = await preview(1);
  assert.equal((await preview()).revision, 2);
  assert.equal((await save(undo.token, 'ignored', 1)).revision, 3);
  assert.deepEqual((await preview()).saved, one.saved);
  assert.deepEqual((await preview(2)).next, update.next);
  await assert.rejects(preview(-1));
  assert.equal(await readFile(file, 'utf8'), text);
  await writeFile(file, text + '\n변경');
  await assert.rejects(save(undo.token, memo, 1));
});

test('policy conflict stays open and a deleted TC cannot supply expectations', async t => {
  const { root, call, bind, store } = await fixture(t);
  await git(root, ['init', '-q']);
  const vault = new Vault(root);
  await writeFile(join(root, 'old.md'), '이전 정책');
  const end = async (path: string, quote: string) => ({ path, quote, anchor: '', hash: (await vault.read(path)).hash });
  await vault.addReason('상충하는 보호 정책', await end('rule.md','초안 충돌 보호'), await end('old.md','이전 정책'),
    { kind: 'conflicts', origin: 'manual' });
  await call(bind);
  await store.delete(fields.ID);
  const draft = (await call({ action: 'preview', hash: bind.hash })).preview!.next;
  assert.match(markdown(draft), /정책 검토 · 충돌함/);
  assert.match(markdown(draft), /대체 TC/);
  assert.doesNotMatch(markdown(draft), /계획 · 기대 결과/);
  assert.ok(draft.rows.some(r => r.links.some(l => l.url.includes('old.md'))));
});

test('duplicate referenced DEC stays in review, independent of a similarly numbered legacy decision', async t => {
  const { root, file, call } = await fixture(t);
  await git(root, ['init', '-q']);
  await writeFile(file, 'FR-1 규칙은 DEC-0004 참조');
  await mkdir(join(root, 'docs/ai'), { recursive: true });
  const decisions = join(root, 'docs/ai/decisions.md');
  const def = '## DEC-0004: 포트\n\n- 상태: 유효\n- 규칙: 4310\n\n';
  await writeFile(decisions, def + def.replace('4310', '4311'));
  const hash = (await call({})).hash;
  const draft = async () => markdown((await call({ action: 'preview', hash })).preview!.next);
  assert.match(await draft(), /정책 충돌/);
  await mkdir(join(root, 'docs/legacy/demo/docs/ai'), { recursive: true });
  await writeFile(join(root, 'docs/legacy/demo/docs/ai/decisions.md'), def + def);
  await writeFile(decisions, def);
  assert.doesNotMatch(await draft(), /정책 충돌/);
});

test('project review without an open document returns only changed links, scoped by suite', async t => {
  const { call, report, bind, file, root } = await fixture(t);
  await call(bind);
  const search = report.cases.find(c => c.id === 'SEARCH')!;
  await call({ ...bind, ...search, line: 3 });
  const other = report.cases.find(c => c.id === bind.id && c.scope !== bind.scope)!;
  await writeFile(join(root, 'other.md'), text);
  await call({ ...bind, ...other, path: 'other.md' });
  assert.equal((await call({ action: 'review', path: undefined })).impacts.length, 0);
  await writeFile(file, text.replace('보호', '경고'));
  const review = await call({ action: 'review', path: undefined });
  assert.deepEqual(review.impacts.map(i => [i.scope, i.id, i.path]), [[bind.scope, bind.id, 'rule.md']]);
  assert.match(review.impacts[0]!.current!.quote, /경고/);
  assert.equal(review.gaps.length, 0);
  assert.equal((await call({ path: 'other.md' })).impacts.filter(i => i.path === 'other.md').length, 1);
});
