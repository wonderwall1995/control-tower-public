import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Vault } from './vault.ts';
import { commit, git, status } from './git.ts';

async function repo() {
  const root = await mkdtemp(path.join(tmpdir(), 'safe-room-'));
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.email', 'test@example.invalid']);
  await git(root, ['config', 'user.name', 'test']);
  await mkdir(path.join(root, 'docs/ai/tasks/REQ-0001'), { recursive: true });
  await mkdir(path.join(root, '.harness'), { recursive: true });
  await writeFile(path.join(root, 'README.md'), '# 홈\nREQ-0001 참고\n');
  await writeFile(path.join(root, 'docs/ai/tasks/REQ-0001/README.md'), '# REQ-0001\n[홈](../../../../README.md) #작업\n');
  await writeFile(path.join(root, '.harness/hidden.md'), '# 숨김\n');
  await writeFile(path.join(root, 'code.ts'), 'export {};\n');
  await git(root, ['add', '.']);
  await git(root, ['commit', '-q', '-m', 'init']);
  return root;
}

test('index lists vault notes with links and tags', async () => {
  const root = await repo();
  try {
    const notes = await new Vault(root).index();
    assert.deepEqual(notes.map(n => n.path), ['README.md', 'docs/ai/tasks/REQ-0001/README.md']);
    assert.deepEqual(notes[0]!.links, ['docs/ai/tasks/REQ-0001/README.md']);
    assert.deepEqual(notes[1]!.links, ['README.md']);
    assert.deepEqual(notes[1]!.tags, ['작업']);
    assert.equal(notes[0]!.title, '홈');
    assert.ok((await new Vault(root).search('참고')).some(h => h.path === 'README.md' && h.line === 2));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('writes refuse stale edits, paths outside the vault and new notes outside data/safe-room', async () => {
  const root = await repo();
  const vault = new Vault(root);
  try {
    const opened = await vault.read('README.md');
    await writeFile(path.join(root, 'README.md'), '# 홈\n에이전트가 고침\n');
    await assert.rejects(vault.write('README.md', '# 내 편집\n', opened.hash), { status: 409 });
    const fresh = await vault.read('README.md');
    await vault.write('README.md', '# 내 편집\n', fresh.hash);
    assert.equal(await readFile(path.join(root, 'README.md'), 'utf8'), '# 내 편집\n');
    await assert.rejects(vault.write('../x.md', '', null), { status: 400 });
    await assert.rejects(vault.write('.harness/hidden.md', '', null), { status: 400 });
    await assert.rejects(vault.write('docs/new.md', '', null), { status: 400 });
    await assert.rejects(vault.write('README.md', '', null), { status: 409 });
    await vault.write('data/safe-room/메모.md', '# 메모\n', null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('commit takes only vault notes, leaving code changes and other staging alone', async () => {
  const root = await repo();
  try {
    await writeFile(path.join(root, 'README.md'), '# 홈 2\n');
    await mkdir(path.join(root, 'data/safe-room'), { recursive: true });
    await writeFile(path.join(root, 'data/safe-room/새.md'), '# 새\n');
    await writeFile(path.join(root, 'code.ts'), 'export const x = 1;\n');
    await git(root, ['add', 'code.ts']);
    const before = await status(root);
    assert.deepEqual([before.branch, before.upstream, before.ahead, before.behind], ['main', null, 0, 0]);
    assert.deepEqual(before.files.map(f => [f.path, f.state]), [['README.md', '수정'], ['data/safe-room/새.md', '새 문서']]);
    await commit(root, 'docs: notes', []);
    assert.deepEqual((await git(root, ['show', '--name-only', '--format=', 'HEAD'])).trim().split('\n').sort(), ['README.md', 'data/safe-room/새.md']);
    assert.equal((await git(root, ['diff', '--cached', '--name-only'])).trim(), 'code.ts');
    assert.deepEqual((await status(root)).files, []);
    await assert.rejects(commit(root, 'x', ['code.ts']));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('REQ-0031: search lists current rules before records and folds letter case and split Hangul', async () => {
  const root = await repo();
  try {
    await writeFile(path.join(root, 'docs/ai/tasks/REQ-0001/README.md'), '# 작업\n' + '- Host 기록\n'.repeat(300));
    await writeFile(path.join(root, 'docs/spec.md'), '# 명세\n\n- host 규칙\n- ' + '메모'.normalize('NFD') + ' 규칙\n');
    const vault = new Vault(root);
    const hits = await vault.search('HOST');
    assert.deepEqual([hits.length, hits[0]!.path], [200, 'docs/spec.md']);
    assert.equal((await vault.search('메모 규칙'))[0]?.line, 4);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('REQ-0031: a CRLF note keeps its line ends; names Windows cannot hold are refused; links out of the repository are not notes', async t => {
  const root = await repo(), out = await mkdtemp(path.join(tmpdir(), 'safe-room-out-'));
  const vault = new Vault(root);
  try {
    await writeFile(path.join(root, 'README.md'), '# a\r\n\r\nb\r\n');
    await vault.write('README.md', '# a\n\nb\nc\n', (await vault.read('README.md')).hash);
    assert.equal(await readFile(path.join(root, 'README.md'), 'utf8'), '# a\r\n\r\nb\r\nc\r\n');
    for (const name of ['CON', 'nul', 'com1', 'a:b', 'q?', '끝점.', '끝칸 ']) await assert.rejects(vault.write(`data/safe-room/${name}.md`, '', null), { status: 400 }, name);
    await vault.write('data/safe-room/contact.md', '# ok\n', null);
    await writeFile(path.join(out, 'secret.md'), '비밀');
    try { await symlink(path.join(out, 'secret.md'), path.join(root, 'docs/link.md')); } catch { t.diagnostic('이 계정은 심볼릭 링크를 만들 수 없어 링크 확인을 건너뜀'); return; }
    await assert.rejects(vault.read('docs/link.md'), { status: 400 });
    assert.ok(!(await vault.paths()).includes('docs/link.md'));
  } finally { await rm(root, { recursive: true, force: true }); await rm(out, { recursive: true, force: true }); }
});

test('REQ-0031: committing a renamed note takes the old name along', async () => {
  const root = await repo();
  try {
    await git(root, ['mv', 'README.md', 'docs/home.md']);
    assert.deepEqual((await status(root)).files, [{ path: 'docs/home.md', state: '이름 바꿈', from: 'README.md' }]);
    await commit(root, 'docs: move', ['docs/home.md']);
    assert.equal(await git(root, ['status', '--porcelain']), '');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('REQ-0032: a code-to-document move stays outside document commits', async () => {
  const root = await repo();
  try {
    await git(root, ['mv', 'code.ts', 'sample.md']);
    assert.deepEqual((await status(root)).files, []);
    await assert.rejects(commit(root, 'docs', ['sample.md']));
    await writeFile(path.join(root, 'README.md'), '# changed');
    await commit(root, 'docs', ['README.md']);
    assert.equal((await git(root, ['show', '--name-only', '--format=', 'HEAD'])).trim(), 'README.md');
    assert.match(await git(root, ['diff', '--cached', '--name-status']), /code.ts/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('REQ-0032: chained unstaged memo moves commit as a pair, even after reopening', async () => {
  const root = await repo();
  try {
    const v = new Vault(root);
    const old = await v.write('data/safe-room/a.md', '# a\n', null);
    await commit(root, 'create', [old.path]);
    const mid = await v.rename(old.path, 'b', old.hash);
    const last = await new Vault(root).rename(mid.path, 'c', (await v.read(mid.path)).hash);
    assert.deepEqual((await status(root)).files, [{ path: last.path, from: old.path, state: '이름 바꿈' }]);
    await commit(root, 'rename', [last.path]);
    const tree = (await git(root, ['ls-tree', '-r', '--name-only', 'HEAD'])).split('\n');
    assert.ok(tree.includes(last.path) && !tree.includes(old.path));
    assert.equal(await git(root, ['status', '--porcelain']), '');
    assert.deepEqual((await status(root)).files, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('REQ-0034: classify legacy and mixed notes without changing evidence roles or files', async () => {
  const { classify, setCategory } = await import('@control-tower/shared/safe-room/catalog.ts');
  const root = await repo();
  const v = new Vault(root);
  try {
    const path = 'data/safe-room/결제.md';
    const text = '# 결제 제품 명세\n## 인수 조건\n검토 중\n';
    const note = await v.write(path, text, null);
    const before = (await v.index()).find(n => n.path === path)!;
    assert.equal(before.classification.category, 'both');
    assert.equal(before.role, 'proposal');
    assert.equal((await v.read(path)).hash, note.hash);
    const saved = await v.write(path, setCategory(text, 'other'), note.hash);
    assert.equal((await new Vault(root).index()).find(n => n.path === path)!.classification.category, 'other');
    assert.equal(setCategory(saved.text, 'auto'), text);
    assert.equal(classify('docs/legacy/app/tests/run.md', 'old').category, 'quality');
    assert.equal(classify('memo.md', '# 일지\n~~~\n# 테스트 계획\n~~~').category, 'other');
    assert.equal(classify('memo.md', '# 제품 문서\n## 품질 문서').category, 'both');
    assert.equal(classify('memo.md', '# 예시 `제품 명세`').category, 'other');
    assert.equal(classify('memo.md', '# 분류\n#제품문서').category, 'product');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('REQ-0034: suggestions show shared evidence without promoting or saving it', async () => {
  const { suggestions } = await import('@control-tower/shared/safe-room/catalog.ts');
  const source = { path: 'data/safe-room/a.md', text: '# 결제 취소 정책\n\nFR-102 #환불' };
  const target = { path: 'docs/tests/refund.md', text: '# 환불 테스트\n\n대상 FR-102 #환불' };
  const title = { path: 'docs/flow.md', text: '# 결제 취소 흐름' };
  const files = [source, target, title,
    { path: 'example.md', text: '# 결제 현황\n~~~\nFR-102 #환불\n~~~' },
    { path: 'docs/legacy/old/a.md', text: 'FR-102' },
    { path: 'data/safe-room/연결.md', text: 'FR-102' }];
  const results = suggestions(source.path, files);
  assert.deepEqual(results.map(s => s.to.path), [target.path, title.path]);
  assert.deepEqual(results[0]!.reasons, ['FR-102', '#환불']);
  assert.equal(results[0]!.to.quote, '대상 FR-102 #환불');
  assert.equal(results[1]!.from.anchor, '결제-취소-정책');
  assert.deepEqual(suggestions('example.md', files), []);
});

test('REQ-0034: confirmed pairs do not consume the five suggestion slots', async () => {
  const { suggestions } = await import('@control-tower/shared/safe-room/catalog.ts');
  const { reasonText, LINKS_HEAD } = await import('@control-tower/shared/safe-room/reasons.ts');
  const docs = Array.from('abcdefg', name => ({ path: 'data/safe-room/' + name + '.md', text: 'FR-123' }));
  const end = (i: number) => ({ path: docs[i]!.path, anchor: '', quote: 'FR-123' });
  const links = LINKS_HEAD + reasonText('검증', end(1), end(0), '2026-12-24');
  const items = suggestions(end(0).path, [...docs, { path: 'data/safe-room/연결.md', text: links }]);
  assert.deepEqual(items.map(s => s.to.path), docs.slice(2).map(d => d.path));
});

test('REQ-0035: feedback changes order locally, deduplicates, caps and reverses', async () => {
  const { suggestions } = await import('@control-tower/shared/safe-room/catalog.ts');
  const { reasonText, LINKS_HEAD } = await import('@control-tower/shared/safe-room/reasons.ts');
  const doc = (name: string, text: string) => ({ path: name + '.md', text });
  const source = doc('main', '#배송 #환불');
  const a = doc('a', '#배송'), b = doc('b', '#환불'), c = doc('c', '#환불');
  const files = [source, a, b, c];
  const end = (path: string) => ({ path, quote: '#환불', anchor: '' });
  const reason = reasonText('환불 정책', end(c.path), end(source.path), '2026-12-24');
  const links = { path: 'data/safe-room/연결.md', text: LINKS_HEAD + reason + reason };
  const ranked = suggestions(source.path, [...files, links]);
  assert.equal(ranked[0]!.to.path, b.path);
  assert.equal(ranked[0]!.adjustment, 1);
  assert.equal(suggestions(source.path, [...files, links], [c.path])[0]!.adjustment, 1);
  assert.equal(suggestions(source.path, files)[0]!.to.path, a.path);
  assert.equal(suggestions(source.path, files, [a.path])[0]!.to.path, b.path);
  assert.equal(suggestions(source.path, files, [c.path, c.path])[1]!.adjustment, 0);
  const more = ['d','e','f'].map(n => doc(n, n + ' #환불'));
  const { suggestionReport } = await import('./suggestions.ts');
  const records = more.map(d => ({ path: d.path, penalty: suggestionReport(source.path, [source,d], []).items[0].options[0] }));
  assert.equal(suggestionReport(source.path, [...files, ...more], records).items[1].adjustment, -2);
  const stale = [source, a, b, doc('c', '변경'), links];
  assert.equal(suggestions(source.path, stale)[1]!.adjustment, 0);
});

test('REQ-0035: corrected tags need independent majority, never override or self-train', async () => {
  const { setCategory } = await import('@control-tower/shared/safe-room/catalog.ts');
  const root = await repo();
  const v = new Vault(root);
  try {
    const text = '#환불 #주문\n';
    const sample = (name: string) => 'data/safe-room/' + name + '.md';
    const current = async () => (await v.index()).find(n => n.path === sample('new'))!.classification;
    const original = await v.write(sample('new'), text, null);
    await v.write(sample('one'), setCategory(text, 'quality'), null);
    assert.equal((await current()).category, 'other');
    const copy = await v.write(sample('two'), setCategory(text, 'quality'), null);
    assert.equal((await current()).category, 'other');
    const two = await v.write(sample('two'), setCategory('독립 기록 ' + text, 'quality'), copy.hash);
    assert.equal((await current()).category, 'quality');
    assert.equal((await current()).manual, false);
    assert.equal((await v.read(sample('new'))).hash, original.hash);
    await v.write(sample('prd'), '# 제품 명세\n' + text, null);
    assert.equal((await v.index()).find(n => n.path === sample('prd'))!.classification.category, 'product');
    await v.write(sample('two'), setCategory(text, 'product'), two.hash);
    assert.equal((await current()).category, 'other');
    await v.write(sample('one'), text, (await v.read(sample('one'))).hash);
    assert.equal((await current()).category, 'other');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('REQ-0037: legacy pairs hide only, exact evidence works either way and survives unrelated edits', async () => {
  const { suggestionReport } = await import('./suggestions.ts');
  const a = { path:'a.md', text:'# 출발\n\n#주문 #환불' };
  const b = { path:'b.md', text:'# 도착\n\n#주문 #환불' };
  const c = { path:'c.md', text:'#환불' };
  const docs = [a,b,c];
  const base = suggestionReport(a.path, docs, []);
  const penalty = base.items[0].options.find(o => o.label === '#환불')!;
  const recorded = [{path:b.path, penalty}];
  assert.deepEqual(suggestionReport(a.path, docs, [{path:b.path}]).items, base.items.slice(1));
  assert.equal(suggestionReport(b.path, docs, [{path:a.path, penalty}]).items[0].adjustment, -1);
  assert.deepEqual(suggestionReport(a.path, [a,{...b,text:b.text+'\n\n별도 메모'},c], recorded).active,[b.path]);
  for (const changed of [[a,c],[a,{...b,text:'# 수정\n\n#주문 #환불'},c],[{...a,text:'교체 #환불'},b,c]]) {
    const r = suggestionReport(a.path, changed, recorded);
    assert.deepEqual(r.active, []);
    assert.equal(r.items[0].adjustment, 0);
  }
  assert.deepEqual(suggestionReport(a.path, docs, []), base);
});

test('tag list and pin preparation exclude commented tags and preserve source positions', async () => {
  const { tagsOf, tagOccurrences } = await import('../../shared/safe-room/links.ts');
  const { preparePins, formatMarkdown } = await import('../../web/src/safe-room/formatMarkdown.ts');
  const text = '# 제목 #제외\n\n기능 #제품\n\n<!-- #숨김 -->\n\n기준 #품질';
  assert.deepEqual(tagsOf(text), ['제품','품질']);
  assert.deepEqual(tagOccurrences(text).map(t => t.line), [3,7]);
  const pins = preparePins({ text, path: 'rule.md', hash: 'v1' }, '기능', '제목-제외');
  assert.deepEqual(pins.map(p => [p.origin,p.line]), [['tag',3],['selection',3],['tag',7]]);
  for (const format of ['bold','italic','comment','h1','h2','h3'] as const) {
    const first = formatMarkdown('문구',0,2,format);
    assert.equal(formatMarkdown(first.text,first.start,first.end,format).text,'문구');
  }
});

test('non-Markdown files under docs/ and data/ are listed, read and searched, never written or reached when ignored', async () => {
  const root = await repo();
  try {
    await mkdir(path.join(root, 'data/local'), { recursive: true });
    await writeFile(path.join(root, 'data/keys.json'), '{"참고":1}\n');
    await writeFile(path.join(root, 'data/local/secret.json'), '{}\n');
    await writeFile(path.join(root, '.gitignore'), 'data/local/\n');
    const vault = new Vault(root);
    const listed = (await vault.index()).map(n => n.path);
    assert.ok(listed.includes('data/keys.json') && !listed.includes('code.ts') && !listed.includes('data/local/secret.json'));
    assert.equal((await vault.read('data/keys.json')).text, '{"참고":1}\n');
    await assert.rejects(vault.read('data/local/secret.json'));
    await assert.rejects(vault.read('data/../code.ts'));
    await assert.rejects(vault.write('data/keys.json', '{}', (await vault.read('data/keys.json')).hash));
    const hits = await vault.search('참고');
    assert.ok(hits.some(h => h.path === 'data/keys.json' && h.line === 1) && !hits.some(h => h.path === 'data/local/secret.json'));
  } finally { await rm(root, { recursive: true, force: true }); }
});
