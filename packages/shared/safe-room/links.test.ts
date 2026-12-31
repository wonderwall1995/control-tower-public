import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findIds, headings, inVault, roleOf, kindOf, outgoing, resolveHref, resolveId, resolveWiki, slug, tagsOf } from './links.ts';

const notes = new Set([
  'README.md', 'docs/structure.md', 'docs/ai/decisions.md', 'docs/ai/tasks/REQ-0009/README.md',
  'docs/legacy/tc-to-json/docs/ai/tasks/REQ-0010/README.md', 'docs/legacy/tc-to-json/docs/ai/decisions.md', 'data/safe-room/아이디어.md',
]);

test('vault membership and kinds', () => {
  assert.ok(inVault('docs/a.md'));
  for (const p of ['.harness/x.md', 'node_modules/a/README.md', 'dist/a.md', '../a.md', 'docs/a.txt', 'a\\b.md']) assert.equal(inVault(p), false, p);
  assert.equal(kindOf('docs/legacy/tc-to-json/README.md'), 'tc');
  assert.equal(kindOf('packages/web/src/tc/README.md'), 'tc');
  assert.equal(kindOf('data/safe-room/a.md'), 'memo');
  assert.equal(kindOf('docs/structure.md'), 'ct');
});

test('relative hrefs resolve inside the vault only', () => {
  assert.deepEqual(resolveHref('docs/ai/handoff.md', 'tasks/REQ-0009/README.md', notes), { path: 'docs/ai/tasks/REQ-0009/README.md', anchor: undefined });
  assert.deepEqual(resolveHref('docs/ai/decisions.md', '../structure.md#4-기능-연결', notes), { path: 'docs/structure.md', anchor: '4-기능-연결' });
  assert.deepEqual(resolveHref('docs/ai/decisions.md', '#dec-0004', notes), { path: 'docs/ai/decisions.md', anchor: 'dec-0004' });
  assert.equal(resolveHref('docs/a.md', '../../outside.md', notes), null);
  assert.equal(resolveHref('docs/a.md', 'https://example.com/a.md', notes), null);
  assert.deepEqual(resolveHref('docs/ai/a.md', 'tasks/REQ-0009', notes)?.path, 'docs/ai/tasks/REQ-0009/README.md');
});

test('wikilinks prefer exact paths, then nearby names', () => {
  assert.equal(resolveWiki('README.md', '아이디어', notes)?.path, 'data/safe-room/아이디어.md');
  assert.equal(resolveWiki('README.md', 'docs/structure', notes)?.path, 'docs/structure.md');
  assert.deepEqual(resolveWiki('README.md', 'structure#Safe Room', notes), { path: 'docs/structure.md', anchor: 'safe-room' });
  assert.equal(resolveWiki('README.md', '없음', notes), null);
});

test('REQ/DEC numbers follow the project the note was written in', () => {
  assert.equal(resolveId('README.md', undefined, 'REQ', '0009', notes)?.path, 'docs/ai/tasks/REQ-0009/README.md');
  assert.deepEqual(resolveId('README.md', undefined, 'DEC', '0004', notes), { path: 'docs/ai/decisions.md', anchor: 'dec-0004' });
  assert.equal(resolveId('README.md', 'tc-to-json', 'REQ', '0010', notes)?.path, 'docs/legacy/tc-to-json/docs/ai/tasks/REQ-0010/README.md');
  assert.equal(resolveId('docs/legacy/tc-to-json/README.md', undefined, 'REQ', '0010', notes)?.path, 'docs/legacy/tc-to-json/docs/ai/tasks/REQ-0010/README.md');
  assert.equal(resolveId('README.md', undefined, 'REQ', '0010', notes), null);
});

test('outgoing links skip code, tags skip headings and colours', () => {
  const text = '# 제목\nREQ-0009 와 [[아이디어]], [구조](docs/structure.md), tc-to-json:REQ-0010\n`REQ-0010` #설계 #163c37 #abc\n```\nDEC-0004\n```\n';
  assert.deepEqual(outgoing('README.md', text, notes), ['data/safe-room/아이디어.md', 'docs/ai/tasks/REQ-0009/README.md', 'docs/legacy/tc-to-json/docs/ai/tasks/REQ-0010/README.md', 'docs/structure.md']);
  assert.deepEqual(tagsOf(text), ['설계']);
  assert.equal(slug('DEC-0004: 전체 폭 Header'), 'dec-0004-전체-폭-header');
});

test('findIds keeps word boundaries and origin prefixes', () => {
  const ids = (s: string) => findIds(s).map(m => [s.slice(m.index, m.index + m.length), m.prefix ?? '']);
  assert.deepEqual(ids('근거(REQ-0008 A7), DEC-0002의, tc-to-json:REQ-0010.'), [['REQ-0008', ''], ['DEC-0002', ''], ['tc-to-json:REQ-0010', 'tc-to-json']]);
  assert.deepEqual(ids('xREQ-0001 REQ-00012 /REQ-0003 REQ-0004-a 근거:REQ-0005'), [['REQ-0005', '']]);
  assert.deepEqual(ids('a'.repeat(50) + ':REQ-0006'), []);
});
test('roles come from the path, and a draft line makes any note a proposal', () => {
  const cases: [string, string][] = [
    ['docs/structure.md', 'knowledge'], ['docs/ai/decisions.md', 'decision'], ['docs/ai/tasks/REQ-0007/README.md', 'task'],
    ['docs/ai/tasks/REQ-0007/sessions/s.md', 'session'], ['docs/ai/handoff.md', 'session'], ['docs/legacy/tc-to-json/docs/ai/decisions.md', 'archive'],
    ['data/safe-room/memo.md', 'proposal'], ['docs/ai/context.md', 'reference'], ['README.md', 'reference'],
  ];
  for (const [path, role] of cases) assert.equal(roleOf(path), role, path);
  assert.equal(roleOf('docs/safe-room-ssot.md', '# 명세\n\n- 상태: 초안. 확정 전\n'), 'proposal');
  assert.equal(roleOf('docs/structure.md', '# 구조\n\n본문\n\n'.repeat(10) + '- 상태: 초안\n'), 'knowledge', 'only a line near the top counts');
});
test('review 3.2: a session does not link to a task created after it (another repository\'s REQ-0017 stays unlinked)', () => {
  const later = new Set([...notes, 'docs/ai/tasks/REQ-0017/README.md', 'docs/ai/tasks/REQ-0017/sessions/2026-12-23_090000_UTC_claude_aaaa.md']);
  assert.equal(resolveId('docs/ai/tasks/REQ-0006/sessions/2026-12-18_120040_UTC_claude_2b7aa3a8.md', undefined, 'REQ', '0017', later), null);
  assert.deepEqual(resolveId('docs/ai/tasks/REQ-0020/sessions/2026-12-24_000000_UTC_codex_bbbb.md', undefined, 'REQ', '0017', later), { path: 'docs/ai/tasks/REQ-0017/README.md' });
  assert.deepEqual(resolveId('docs/structure.md', undefined, 'REQ', '0017', later), { path: 'docs/ai/tasks/REQ-0017/README.md' }, 'notes without a date are not judged by time');
});

test('REQ-0031: draft marks in every form; headings share the fences and anchors of lookups', () => {
  for (const mark of ['- 상태: 초안', '- **상태**: 초안', '- 상태 : 초안', '- 상태: **초안**. 인용 금지', '---\nstatus: draft\n---', '- 상태: 제안', '| 상태 | 초안 |']) assert.equal(roleOf('docs/x.md', `# t\n\n${mark}\n`), 'proposal', mark);
  for (const mark of ['- 상태: 유효', '- 이전 상태: 초안', '- 상태: 초안으로 되돌리지 않음', '본문에서 초안을 말함', '']) assert.equal(roleOf('docs/x.md', `# t\n\n${mark}\n`), 'knowledge', mark);
  assert.deepEqual(headings('# t\n\n~~~\n```\n## 코드 속\n~~~\n\n## 책임\n\n## 책임\n').map(h => h.slug), ['t', '책임', '책임-1']);
});
