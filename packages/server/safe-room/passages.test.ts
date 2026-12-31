import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocks } from '@control-tower/shared/safe-room/links.ts';
import { connect, occurrences, plain } from './passages.ts';

const decisions = `# 결정 사항

## DEC-0003: 용광로 구조

- 날짜: 2026-12-18
- 상태: 유효
- 대체 대상: [DEC-0002](#dec-0002-이관)의 \`packages/tc\` 배치
- 근거: [REQ-0007](tasks/REQ-0007/README.md)

## DEC-0002: 이관

- 상태: 일부 대체됨 — 배치(\`packages/tc\`)는 [DEC-0003](#dec-0003-용광로-구조)으로 대체. 이관 방식은 유효.
- 대체 대상: 없음
- 근거: [REQ-0006](tasks/REQ-0006/README.md)

## DEC-0005: 다른 결정

- 상태: 유효
- 근거: [REQ-0011](tasks/REQ-0011/README.md)
`;
const files = [
  { path: 'docs/ai/decisions.md', text: decisions },
  { path: 'docs/ai/tasks/REQ-0006/README.md', text: '# REQ-0006: tc를 packages/tc로 이관\n\n## 완료 조건\n\n- [x] 옮김\n' },
  { path: 'docs/ai/tasks/REQ-0007/README.md', text: '# REQ-0007: 재배치\n\n- packages/tc-old는 다른 이야기\n' },
  { path: 'docs/ai/tasks/REQ-0011/README.md', text: '# REQ-0011: 교체\n\n- 목표: 기능 이름 접두사로 바꾼다\n' },
  { path: 'docs/a.md', text: '# A\n\n공통 문구는 DEC-0003을 따른다.\n' },
  { path: 'docs/b.md', text: '# B\n\n공통 문구는 DEC-0005를 따른다.\n' },
  { path: 'docs/legacy/tc-to-json/docs/ai/decisions.md', text: '# 결정\n\n## DEC-0002: 원본의 다른 결정\n\n- 상태: 유효\n' },
  { path: 'docs/legacy/tc-to-json/README.md', text: '# 원본\n\n원본 문구 DEC-0002 참고, 없는 DEC-0099도 적음.\n' },
];

test('blocks keep heading trail, sections, list items and table rows', () => {
  const b = blocks('# T\n\n문단\n둘째 줄\n\n## S\n\n- 항목\n  이어짐\n- 둘\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```\nDEC-0001\n```\n');
  assert.deepEqual(b.map(x => x.kind), ['heading', 'para', 'heading', 'item', 'item', 'row', 'row', 'code']);
  assert.equal(b[1]!.text, '문단\n둘째 줄');
  assert.equal(b[3]!.text, '- 항목\n  이어짐');
  assert.deepEqual(b[3]!.trail, ['T', 'S']);
  assert.equal(b[3]!.section, 2);
  assert.equal(b[3]!.anchor, 's');
});

test('search copy drops Markdown syntax; identifiers do not match longer ones', () => {
  assert.equal(plain('- 배치(`packages/tc`)는 [DEC-0003](#x)으로 **대체**'), '배치(packages/tc)는 DEC-0003으로 대체');
  assert.deepEqual(occurrences('packages/tc-old packages/tc(legacy) xpackages/tc packages/tc/', 'packages/tc'), [16, 49]);
  assert.deepEqual(occurrences('기능 이름 접두사를 쓴다', '기능 이름 접두사'), [0]);
});

test('a partly replaced decision leads to its replacement and the tasks named as 근거', () => {
  const r = connect('packages/tc', 'docs/ai/tasks/REQ-0006/README.md', files);
  assert.equal(r.inSource, 1);
  assert.ok(!r.matches.some(m => m.path === 'docs/ai/tasks/REQ-0006/README.md'), 'the note it came from is counted, not listed');
  assert.ok(!r.matches.some(m => m.path === 'docs/ai/tasks/REQ-0007/README.md'), 'packages/tc-old is not packages/tc');
  const d2 = r.decisions.find(d => d.id === 'DEC-0002')!;
  assert.equal(d2.why, 'section');
  assert.equal(d2.state, '일부 대체됨');
  assert.match(d2.status, /배치\(packages\/tc\)는 DEC-0003으로 대체/);
  assert.deepEqual(r.changes.map(c => [c.by.id, c.replaces.id]), [['DEC-0003', 'DEC-0002']]);
  assert.deepEqual(r.tasks.map(t => [t.id, t.via.id]).sort(), [['REQ-0006', 'DEC-0002'], ['REQ-0007', 'DEC-0003']]);
});

test('two decisions in one file stay apart; origin numbers stay with their origin', () => {
  const a = connect('공통 문구는', 'docs/a.md', files.filter(f => f.path !== 'docs/b.md'));
  assert.deepEqual(a.decisions, [], 'naming a decision next to the wording is not evidence');
  assert.deepEqual(a.candidates.map(d => [d.id, d.why]), [['DEC-0003', 'cited']]);
  const both = connect('공통 문구는', 'docs/a.md', files);
  assert.deepEqual(both.candidates.map(d => d.id).sort(), ['DEC-0003', 'DEC-0005'], 'each passage brings only the decision it names');
  const legacy = connect('원본 문구', 'docs/legacy/tc-to-json/README.md', files);
  assert.deepEqual(legacy.candidates.map(d => [d.id, d.path]), [['tc-to-json:DEC-0002', 'docs/legacy/tc-to-json/docs/ai/decisions.md']]);
});

test('a phrase in a task points at the decision resting on that task, as a candidate only', () => {
  const r = connect('기능 이름 접두사', 'data/safe-room/memo.md', files);
  assert.deepEqual(r.matches.map(m => m.path), ['docs/ai/tasks/REQ-0011/README.md']);
  assert.deepEqual(r.decisions, []);
  assert.deepEqual(r.candidates.map(d => [d.id, d.why]), [['DEC-0005', 'basis']]);
  assert.deepEqual([r.changes, r.tasks], [[], []], 'candidates are not followed');
});

test('a test-record paragraph naming other decisions does not leak them into the evidence', () => {
  // Like REQ-0013's acceptance notes: one paragraph that mentions both phrases and the decisions of both.
  const record = { path: 'docs/ai/tasks/REQ-0013/README.md', text: '# REQ-0013\n\n## 현재 상태\n\n시험 1 `packages/tc` → DEC-0002·DEC-0003, 시험 4 "기능 이름 접두사" → DEC-0005.\n' };
  const withRecord = [...files, record];
  const tc = connect('packages/tc', 'docs/ai/tasks/REQ-0006/README.md', withRecord);
  assert.deepEqual(tc.decisions.map(d => d.id).sort(), ['DEC-0002', 'DEC-0003']);
  assert.ok(tc.candidates.some(d => d.id === 'DEC-0005' && d.why === 'cited'), 'the record shows up as a candidate');
  assert.ok(tc.matches.some(m => m.path === record.path), 'the record itself is still found');
  const prefix = connect('기능 이름 접두사', 'docs/ai/tasks/REQ-0006/README.md', withRecord);
  assert.deepEqual(prefix.decisions, []);
  assert.deepEqual(prefix.changes, [], 'DEC-0002 and DEC-0003 are not pulled in through the record');
  assert.deepEqual(prefix.candidates.map(d => [d.id, d.notes]), [['DEC-0005', 2], ['DEC-0002', 1], ['DEC-0003', 1]], 'the decision two notes point at comes first');
});

test('every passage is ranked before the list is cut, so a spec is not crowded out by tasks', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ path: `docs/ai/tasks/REQ-${String(100 + i).padStart(4, '0')}/README.md`, text: '# 작업\n\n- TC 서버 코드를 옮김\n' }));
  const r = connect('TC 서버 코드', 'README.md', [...many, { path: 'docs/structure.md', text: '# 구조\n\n- TC 서버 코드는 packages/server/tc/에 둔다.\n' }]);
  assert.equal(r.total, 41);
  assert.equal(r.matches.length, 30);
  assert.equal(r.matches[0]!.path, 'docs/structure.md');
});

test('dated decisions are found where they are, shown unclassified, and linked when a DEC replaces them by anchor', () => {
  const text = '# 결정\n\n## DEC-0004: 새 Header\n\n- 상태: 유효\n- 대체 대상: [2026-12-08 Header](#2026-12-08-header)의 위치\n\n## 2026-12-10: Hermes 원격 접근 안 함\n\n- 사용자 지시: Hermes는 원격으로 접속하지 않는다.\n\n## 2026-12-08: Header\n\n- 일부 대체됨: 위치는 DEC-0004.\n- Header는 단색.\n';
  const docs = [{ path: 'docs/ai/decisions.md', text }];
  const hermes = connect('원격으로 접속하지', 'README.md', docs);
  assert.deepEqual(hermes.decisions.map(d => [d.id, d.state, d.form]), [['2026-12-10', '미분류', 'dated']]);
  const header = connect('Header는 단색', 'README.md', docs);
  assert.deepEqual(header.decisions.map(d => [d.id, d.state]), [['2026-12-08', '일부 대체됨']]);
  assert.deepEqual(header.changes.map(c => [c.by.id, c.replaces.id]), [['DEC-0004', '2026-12-08']]);
});

test('no match means no connection, and one-letter queries are refused', () => {
  assert.deepEqual(connect('없는 표현', 'docs/a.md', files), { query: '없는 표현', from: 'docs/a.md', total: 0, inSource: 0, matches: [], decisions: [], candidates: [], changes: [], tasks: [] });
  assert.equal(connect('공', 'docs/a.md', files).total, 0);
});
test('review 3.4: connect follows the whole written replacement path, each decision once', () => {
  const chain = '# 결정\n\n## DEC-0003: C\n\n- 상태: 유효\n- 대체 대상: DEC-0002\n- 규칙: zebraqueue.\n\n## DEC-0002: B\n\n- 상태: 대체됨\n- 대체 대상: DEC-0001\n- 규칙: yakqueue.\n\n## DEC-0001: A\n\n- 상태: 대체됨\n- 규칙: quartzqueue.\n';
  const r = connect('quartzqueue', 'docs/x.md', [{ path: 'docs/ai/decisions.md', text: chain }]);
  assert.deepEqual(r.changes.map(c => `${c.by.id}>${c.replaces.id}`), ['DEC-0002>DEC-0001', 'DEC-0003>DEC-0002']);
});
