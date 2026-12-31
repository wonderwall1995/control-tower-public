import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isReadOnly, LINKS_NOTE } from '@control-tower/shared/safe-room/links.ts';
import { reasonsOf } from '@control-tower/shared/safe-room/reasons.ts';
import { context } from './context.ts';
import { git } from './git.ts';
import { Vault } from './vault.ts';

async function vault(files: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), 'safe-room-links-'));
  await git(root, ['init', '-q']);
  for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(root, name)), { recursive: true }); await writeFile(path.join(root, name), text); }
  return { root, v: new Vault(root), text: (name: string) => readFile(path.join(root, name), 'utf8'), done: () => rm(root, { recursive: true, force: true }) };
}
const spec = '# 로그인\n\n## 1. 규칙\n\n- 비밀번호는 **12자리** 이상이다.\n';

test('REQ-0031: a reason joins two passages in one Markdown note, finds them by its own words, and is never evidence', async () => {
  const { v, text, done } = await vault({ 'docs/login.md': spec, 'data/safe-room/옛 메모 (1).md': '# 옛 메모\n\n아마 8자리 이상 `코드`였다.\n' });
  try {
    const from = { path: 'docs/login.md', anchor: '1-규칙', quote: '비밀번호는 12자리 이상이다.' }, to = { path: 'data/safe-room/옛 메모 (1).md', anchor: '옛-메모', quote: '아마 8자리 이상 코드였다.' };
    const { reasons } = await v.addReason('기준이  헷갈려\n가입 시험이 실패했던 사건', from, to);
    assert.deepEqual(reasons.map(r => [r.reason, r.from.path, r.from.state, r.to.path, r.to.anchor, r.to.state]), [['기준이 헷갈려 가입 시험이 실패했던 사건', from.path, 'ok', to.path, to.anchor, 'ok']]);
    await v.addReason('두 번째 이유', to, from);
    assert.equal((await v.reasons()).length, 2);
    assert.match(await text(LINKS_NOTE), /^# 연결 이유\n[\s\S]*\n## 기준이 헷갈려 가입 시험이 실패했던 사건\n\n- 출발: \[login\]\(\.\.\/\.\.\/docs\/login\.md#/);
    // No word of the question is in either passage: only the reason brings them back, as related notes.
    const r = context('가입 시험 실패 사건', await v.files());
    assert.equal(r.result, 'insufficient_evidence');
    assert.deepEqual(r.related.slice(0, 2).map(x => x.path), [from.path, to.path]);
    assert.match(r.related[0]!.why, /관계 미지정 · 출처 미상 · 연결 이유/);
    assert.ok(![...r.evidence, ...r.related].some(x => x.path === LINKS_NOTE));
    await writeFile(v.file('docs/login.md'), spec.replace('12', '14'));
    assert.equal((await v.reasons())[0]!.from.state, 'changed');
    await rm(v.file('docs/login.md'));
    assert.equal((await v.reasons())[0]!.from.state, 'missing');
    for (const bad of [['', from, to], ['x', { ...from, quote: ' ' }, to], ['x', to, to]] as const) await assert.rejects(v.addReason(bad[0], bad[1], bad[2]), { status: 400 });
    await assert.rejects(v.addReason('x', { ...from, path: 'docs/none.md' }, to), { status: 404 });
    assert.deepEqual(reasonsOf([{ path: LINKS_NOTE, text: '# 연결 이유\n\n## 반쪽\n\n- 출발: [a](../../a.md)\n' }]), [], 'an entry broken by hand is skipped');
  } finally { await done(); }
});

test('REQ-0031: renaming a memo keeps the links of other memos; other notes are named, not changed', async () => {
  const { root, v, text, done } = await vault({
    'data/safe-room/a.md': '# a\n\n[나](#a) [밖](../../docs/x.md)\n', 'docs/x.md': '# X\n\n[a](../data/safe-room/a.md)\n',
    'data/safe-room/b.md': '# b\r\n\r\n[a](a.md#a) [[a]] [[a#a|별칭]] [[data/safe-room/a]] `[[a]]` [x](../../docs/x.md)\r\n', 'data/safe-room/c.md': '# c\n',
  });
  try {
    await v.addReason('왜', { path: 'data/safe-room/a.md', anchor: 'a', quote: '나 밖' }, { path: 'docs/x.md', anchor: 'x', quote: 'a' });
    const base = (await v.read('data/safe-room/a.md')).hash;
    await assert.rejects(v.rename('data/safe-room/a.md', 'c', base), { status: 409 });
    for (const name of ['', '../x', 'CON', 'a/b']) await assert.rejects(v.rename('data/safe-room/a.md', name, base), { status: 400 }, name);
    await assert.rejects(v.rename('data/safe-room/a.md', 'n', 'stale'), { status: 409 });
    const done1 = await v.rename('data/safe-room/a.md', '새 이름 (2)', base);
    assert.deepEqual([done1.path, done1.updated.sort(), done1.outside], ['data/safe-room/새 이름 (2).md', ['data/safe-room/b.md', LINKS_NOTE], ['docs/x.md']]);
    assert.ok(!existsSync(path.join(root, 'data/safe-room/a.md')));
    assert.equal(await text('data/safe-room/새 이름 (2).md'), '# 새 이름 (2)\n\n[나](#새-이름-2) [밖](../../docs/x.md)\n');
    const href = '새%20이름%20%282%29.md';
    assert.equal(await text('data/safe-room/b.md'), `# b\r\n\r\n[a](${href}#새-이름-2) [[새 이름 (2)]] [[새 이름 (2)#새-이름-2|별칭]] [[data/safe-room/새 이름 (2)]] \`[[a]]\` [x](../../docs/x.md)\r\n`);
    const moved = (await v.reasons())[0]!.from;
    assert.equal(moved.path, done1.path);
    assert.equal(moved.anchor, '새-이름-2');
    assert.equal(moved.state, 'ok');
    assert.deepEqual((await v.index()).find(n => n.path === 'data/safe-room/b.md')!.links, ['data/safe-room/새 이름 (2).md', 'docs/x.md']);
    const upper = await v.rename('data/safe-room/c.md', 'C', (await v.read('data/safe-room/c.md')).hash);
    assert.equal(upper.path, 'data/safe-room/C.md', 'only the letter case changes');
  } finally { await done(); }
});

test('REQ-0031: only my memos can be deleted; originals, past sessions and marked notes are read-only', async () => {
  const { v, done } = await vault({ 'docs/x.md': '# X\n', 'docs/legacy/tc/a.md': '# a\n', 'data/safe-room/m.md': '# m\n', 'data/safe-room/lock.md': '# 잠금\n\n- 읽기 전용\n' });
  try {
    const hash = async (p: string) => (await v.read(p)).hash;
    for (const p of ['docs/x.md', 'docs/legacy/tc/a.md', 'data/safe-room/lock.md']) await assert.rejects(v.remove(p, await hash(p)), { status: 403 }, p);
    for (const p of ['docs/legacy/tc/a.md', 'data/safe-room/lock.md']) await assert.rejects(v.write(p, 'x', await hash(p)), { status: 403 }, p);
    await v.write('docs/x.md', '# Y\n', await hash('docs/x.md'));
    await assert.rejects(v.remove('data/safe-room/m.md', 'stale'), { status: 409 });
    await v.remove('data/safe-room/m.md', await hash('data/safe-room/m.md'));
    assert.ok(!(await v.paths()).includes('data/safe-room/m.md'));
    await v.addReason('왜', { path: 'docs/x.md', anchor: '', quote: 'Y' }, { path: 'data/safe-room/lock.md', anchor: '', quote: '잠금' });
    await assert.rejects(v.remove(LINKS_NOTE, await hash(LINKS_NOTE)), { status: 403 });
  } finally { await done(); }
  for (const mark of ['- 읽기 전용', '- **읽기 전용**: 예', '읽기전용', '| 읽기 전용 | 네 |']) assert.ok(isReadOnly('docs/x.md', `# t\n\n${mark}\n`), mark);
  for (const text of ['- 읽기 전용: 아니오', '이 화면은 읽기 전용이다.', '']) assert.ok(!isReadOnly('docs/x.md', `# t\n\n${text}\n`), text);
  assert.ok(isReadOnly('docs/ai/tasks/REQ-0001/sessions/a.md', '') && !isReadOnly('docs/ai/handoff.md', ''));
});

test('REQ-0032: a failed link rewrite restores the source and prior writes', async () => {
  const source = 'data/safe-room/a.md';
  const before = { [source]: '# a\n', 'data/safe-room/b.md': '[[a]]', 'data/safe-room/c.md': '[a](a.md)' };
  const { v, text, done } = await vault(before);
  try {
    const write = v.write.bind(v);
    v.write = async (file, value, hash) => {
      if (file.endsWith('/c.md')) throw new Error('injected failure');
      return write(file, value, hash);
    };
    await assert.rejects(v.rename(source, 'new', (await v.read(source)).hash), /injected failure/);
    for (const [file, value] of Object.entries(before)) assert.equal(await text(file), value);
    assert.ok(!existsSync(v.file('data/safe-room/new.md')));
  } finally { await done(); }
});

test('REQ-0032: retain both passages and check their section when text moves', async () => {
  const file = 'data/safe-room/a.md';
  const { v, done } = await vault({ [file]: '# 제목\n## 결제\n어제의 관찰\n\n오늘의 관찰\n' });
  try {
    const end = { path: file, anchor: '결제', quote: '어제의 관찰' };
    await v.addReason('중복 승인', end, { ...end, quote: '오늘의 관찰' });
    const answer = context('중복 승인', await v.files());
    assert.deepEqual(answer.related.map(r => r.quote), ['어제의 관찰', '오늘의 관찰']);
    await v.write(file, '# 제목\n## 결제\n오늘의 관찰\n## 이동\n어제의 관찰', (await v.read(file)).hash);
    const [link] = await v.reasons();
    assert.equal(link!.from.state, 'changed');
    assert.equal(link!.to.state, 'ok');
  } finally { await done(); }
});

test('REQ-0039: typed links preserve provenance, legacy is unknown, stale selections cannot save', async () => {
  const { relationLabel } = await import('@control-tower/shared/safe-room/reasons.ts');
  const a = {path:'docs/a.md',anchor:'',quote:'로그인 시험'};
  const b = {path:'docs/b.md',anchor:'',quote:'로그인 기준'};
  const {v,done} = await vault({[a.path]:a.quote,[b.path]:b.quote});
  try {
    await v.addReason('기존 관계',a,b);
    const before = await v.read(LINKS_NOTE);
    const choice = {kind:'verifies',origin:'suggested'} as const;
    await v.addReason('검증 기준',a,b,choice);
    const [legacy,link] = await new Vault(v.root).reasons();
    assert.equal(legacy.relation,undefined);
    assert.ok((await v.read(LINKS_NOTE)).text.startsWith(before.text));
    assert.deepEqual(link.relation,{...choice,confirmedBy:'user'});
    assert.equal(relationLabel(link),'검증함');
    assert.equal(relationLabel(link,true),'검증받음');
    assert.equal(link.from.hash,(await v.read(a.path)).hash);
    await writeFile(v.file(a.path),a.quote+'\n\n별도 기록');
    assert.equal((await v.reasons())[1].from.state,'revised');
    await assert.rejects(v.addReason('stale',link.from,b,choice),{status:409});
    await writeFile(v.file(a.path),a.quote+'\n'+a.quote);
    assert.equal((await v.reasons())[1].from.state,'ambiguous');
    await assert.rejects(v.addReason('duplicate',a,b,choice),{status:409});
    assert.equal((await v.reasons()).length,2);
  } finally { await done(); }
});

test('REQ-0039: retire a line, keep adjacent evidence, reject cycles and flag manual merges', async () => {
  const { reasonText } = await import('@control-tower/shared/safe-room/reasons.ts');
  const a = {path:'docs/a.md',anchor:'',quote:'환불 기간 7일'};
  const b = {path:'docs/b.md',anchor:'',quote:'환불 기간 14일'};
  const {v,done} = await vault({[a.path]:a.quote+'\n\n배송 기준 국내', [b.path]:b.quote});
  const choice = {kind:'supersedes',origin:'manual'} as const;
  try {
    const {reasons:[link]} = await v.addReason('기간 변경',b,a,choice);
    const answer = context('환불 기간',await v.files());
    assert.deepEqual(answer.evidence.map(e=>e.path),[b.path]);
    assert.ok(answer.related.some(e=>e.quote.includes('7일')));
    assert.ok(context('배송 기준',await v.files()).evidence.some(e=>e.path===a.path));
    await assert.rejects(v.addReason('역방향',a,b,choice),{status:409});
    const note = await v.read(LINKS_NOTE);
    await writeFile(v.file(LINKS_NOTE),note.text+reasonText('역방향',link.to,link.from,'2026-12-24',choice));
    assert.ok((await v.reasons()).every(r=>r.cycle));
    assert.equal(context('환불 기간',await v.files()).result,'conflict');
  } finally { await done(); }
});

test('REQ-0039: conflicting current claims do not select a winner and a memo cannot supersede a rule', async () => {
  const a = {path:'docs/a.md',anchor:'',quote:'환불 기간 7일'};
  const b = {path:'docs/b.md',anchor:'',quote:'환불 기간 14일'};
  const c = {path:'data/safe-room/c.md',anchor:'',quote:'환불 기간 3일'};
  const {v,done} = await vault({[a.path]:a.quote,[b.path]:b.quote,[c.path]:c.quote});
  try {
    await v.addReason('메모',c,a,{kind:'supersedes',origin:'manual'});
    assert.equal(context('환불 기간',await v.files()).evidence.length,2);
    await v.addReason('확인 필요',a,b,{kind:'conflicts',origin:'manual'});
    const r = context('환불 기간',await v.files());
    assert.equal(r.result,'conflict');
    assert.equal(r.evidence.length,0);
    assert.ok(r.reviewRequired);
  } finally { await done(); }
});

test('REQ-0039: a deleted replacement does not silently reinstate the prior policy', async () => {
  const a = {path:'docs/a.md',anchor:'',quote:'환불 기간 7일'};
  const b = {path:'docs/b.md',anchor:'',quote:'환불 기간 14일'};
  const {v,done} = await vault({[a.path]:a.quote,[b.path]:b.quote});
  try {
    await v.addReason('기한 변경',b,a,{kind:'supersedes',origin:'manual'});
    await rm(v.file(b.path));
    const r = context('환불 기간',await v.files());
    assert.equal(r.result,'conflict');
    assert.ok(!r.evidence.some(e=>e.path===a.path));
  } finally { await done(); }
});

test('REQ-0039: competing replacements require review before the top result limit', async () => {
  const a = {path:'docs/a.md',anchor:'',quote:'환불 기간 7일'};
  const b = {path:'docs/b.md',anchor:'',quote:'환불 기간 14일'};
  const c = {path:'docs/c.md',anchor:'',quote:'환불 기간 21일'};
  const {v,done} = await vault({[a.path]:a.quote,[b.path]:b.quote,[c.path]:c.quote});
  try {
    for (const from of [b,c]) await v.addReason('변경',from,a,{kind:'supersedes',origin:'manual'});
    const r = context('환불 기간',await v.files(),{limit:1});
    assert.equal(r.result,'conflict');
    assert.equal(r.evidence.length,0);
    assert.equal(r.conflicts.length,2);
  } finally { await done(); }
});
