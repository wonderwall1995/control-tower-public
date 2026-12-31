import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { context, documentOf, terms } from './context.ts';

const decisions = `# 결정 사항

## DEC-0003: 용광로 구조

- 상태: 유효
- 대체 대상: [DEC-0002](#dec-0002-이관)의 \`packages/tc\` 배치
- 근거: [REQ-0007](tasks/REQ-0007/README.md)
- 사용자 지시: tc 서버 코드 → \`packages/server/tc/\`.

## DEC-0002: 이관

- 상태: 일부 대체됨 — 배치(\`packages/tc\`)는 DEC-0003으로 대체. 가드·같은 포트 병합은 유효.
- 근거: [REQ-0006](tasks/REQ-0006/README.md)
- 서버 가드: tc 서버 코드는 같은 포트에 붙인다.

## DEC-0009: UI ID

- 상태: 유효
- 변경 내용: 화면 ID는 기능 이름으로 시작한다.

## 2026-12-10: 원격 접근 안 함

- 사용자 지시: Hermes 서버 원격 접근은 하지 않는다.
`;
const files = [
  { path: 'docs/ai/decisions.md', text: decisions },
  { path: 'docs/structure.md', text: '# 구조\n\n## 2. 파일 위치\n\n- 원본 도구의 서버 코드는 server 기능 폴더로 간다(tc 서버 코드 → `packages/server/tc/`).\n\n## 6. 이후 단계\n\n- tc 서버 코드를 나중에 앱으로 옮길 수도 있다.\n' },
  { path: 'docs/ai/tasks/REQ-0007/README.md', text: '# REQ-0007: 재배치\n\n- tc 서버 코드를 packages/server/tc로 옮김.\n' },
  { path: 'docs/ai/tasks/REQ-0006/README.md', text: '# REQ-0006: 이관\n\n- tc 서버 코드를 packages/tc로.\n' },
  // A test-record paragraph naming the phrases and other decisions together (like REQ-0013's notes).
  { path: 'docs/ai/tasks/REQ-0013/README.md', text: '# REQ-0013\n\n## 현재 상태\n\n시험: tc 서버 코드 → DEC-0003, 화면 ID → DEC-0009.\n' },
  { path: 'docs/safe-room-ssot.md', text: '# 초안\n\n- 상태: 초안. 확정 전 인용 금지.\n\n## 예시\n\n- tc 서버 코드는 packages/server/tc/에 둔다.\n' },
  { path: 'docs/legacy/tc-to-json/docs/ai/tasks/REQ-0010/README.md', text: '# REQ-0010: 원본 작업\n\n- tc 서버 코드는 src/server에 둔다.\n' },
  { path: 'data/safe-room/memo.md', text: '# 메모\n\n- tc 서버 코드는 앞으로 apps/tc에 두자.\n' },
];

test('question words: particles, asking words and the closing verb come off', () => {
  assert.deepEqual(terms('TC 서버 코드는 지금 어디에 둬야 해?'), ['TC', '서버', '코드']);
  assert.deepEqual(terms('server와 web은 서로 import해도 돼?'), ['server', 'web', '서로', 'import']);
  assert.deepEqual(terms('Safe-room 새 메모는 어디에 저장돼?'), ['Safe-room', '메모', '저장']);
  assert.deepEqual(terms('없는 낱말은 근거 부족이야?'), ['없는', '낱말', '근거', '부족']);
  assert.deepEqual(terms('언어 규칙은 뭐야'), ['언어', '규칙'], 'a noun keeps its 어 when it is not the closing verb');
});

test('the current rule comes from specs and valid decisions, the replacing decision first, with its history', () => {
  const r = context('TC 서버 코드는 지금 어디에 둬야 해?', files, { limit: 3 });
  assert.equal(r.result, 'supported');
  assert.equal(r.statement, null);
  const ids = r.evidence.map(e => e.id ?? e.section);
  assert.deepEqual([...ids].sort(), ['2. 파일 위치', 'DEC-0003'], 'DEC-0002 is background here: the decision that replaced it answers too');
  const dec3 = r.evidence.find(e => e.id === 'DEC-0003')!;
  assert.equal(dec3.quote, '- 사용자 지시: tc 서버 코드 → `packages/server/tc/`.');
  assert.equal(dec3.contentHash, createHash('sha256').update(decisions).digest('hex'));
  assert.ok(decisions.split('\n')[dec3.line - 1]!.includes(dec3.quote), 'the quote is the original line at that line number');
  const background = r.history.find(h => h.kind === 'replaces' && h.id === 'DEC-0002' && h.of === 'DEC-0003')!;
  assert.match(background.line, /배치\(packages\/tc\)는 DEC-0003으로 대체. 가드·같은 포트 병합은 유효/, 'its 상태 line rides along');
  assert.ok(r.related.some(x => x.section.startsWith('DEC-0002') && x.why.startsWith('대체한 결정')));
  assert.ok(r.history.some(h => h.kind === 'basis' && h.id === 'REQ-0007' && h.of === 'DEC-0003'));
  const paths = r.evidence.map(e => e.path);
  for (const p of ['docs/ai/tasks/REQ-0013/README.md', 'docs/safe-room-ssot.md', 'data/safe-room/memo.md', 'docs/legacy/tc-to-json/docs/ai/tasks/REQ-0010/README.md'])
    assert.ok(!paths.includes(p), `${p} is not current evidence`);
  assert.ok(!r.evidence.some(e => e.id === 'DEC-0009'), 'a test record naming DEC-0009 does not make it evidence');
  assert.ok(!r.evidence.some(e => e.section === '6. 이후 단계'), 'a plan section is not the current rule');
});

test('history intent answers from tasks and originals; drafts, memos and plans are related with the reason', () => {
  const h = context('TC 서버 코드는 어디에', files, { intent: 'history', limit: 10 });
  assert.ok(h.evidence.some(e => e.path === 'docs/ai/tasks/REQ-0007/README.md'));
  assert.ok(h.evidence.some(e => e.path === 'docs/legacy/tc-to-json/docs/ai/tasks/REQ-0010/README.md' && e.source === 'tc-to-json'));
  const c = context('TC 서버 코드는 어디에', files, { limit: 1 });
  assert.equal(c.truncated, true);
  const why = Object.fromEntries(context('TC 서버 코드는 어디에', files, { limit: 3 }).related.map(x => [x.path + '#' + x.section, x.why]));
  assert.ok(Object.entries(why).some(([k, v]) => k.startsWith('docs/safe-room-ssot.md') && v.startsWith('제안')), JSON.stringify(why));
});

test('an unclassified dated decision is related, not evidence; nothing found is insufficient evidence', () => {
  const r = context('Hermes 원격 접근은 해도 돼?', files);
  assert.equal(r.result, 'insufficient_evidence');
  assert.deepEqual(r.evidence, []);
  assert.ok(r.related.some(x => x.why.startsWith('날짜형 결정')));
  assert.equal(context('우주선 연료는 어디에 넣어?', files).result, 'insufficient_evidence');
});

test('a replacement cycle or a number defined twice is a conflict, never one picked answer', () => {
  const cycle = '# 결정\n\n## DEC-0001: 가\n\n- 상태: 유효\n- 대체 대상: DEC-0002\n- 규칙: 포트는 4310\n\n## DEC-0002: 나\n\n- 상태: 유효\n- 대체 대상: DEC-0001\n- 규칙: 포트는 4311\n';
  const r = context('포트 규칙은?', [{ path: 'docs/ai/decisions.md', text: cycle }]);
  assert.equal(r.result, 'conflict');
  assert.match(r.conflicts[0]!.why, /순환/);
  const twice = '# 결정\n\n## DEC-0004: 포트\n\n- 상태: 유효\n- 규칙: 포트는 4310\n\n## DEC-0004: 포트 다시\n\n- 상태: 유효\n- 규칙: 포트는 4311\n';
  const d = context('포트 규칙은?', [{ path: 'docs/ai/decisions.md', text: twice }]);
  assert.equal(d.result, 'conflict');
  assert.match(d.conflicts[0]!.why, /2번 정의/);
});

test('a document or one section comes back as written, with the hash of the whole note', () => {
  const doc = files[1]!;
  const whole = documentOf(doc);
  assert.equal(whole.text, doc.text);
  assert.equal(whole.role, 'knowledge');
  const part = documentOf(doc, '2-파일-위치');
  assert.equal(part.text, '## 2. 파일 위치\n\n- 원본 도구의 서버 코드는 server 기능 폴더로 간다(tc 서버 코드 → `packages/server/tc/`).');
  assert.equal(part.contentHash, whole.contentHash);
  assert.equal(documentOf(doc, '없는-절').text, '');
});

test('Codex Q2: only 유효 or 일부 대체됨 decisions are current; a partly replaced one stays evidence when its replacement does not answer', () => {
  for (const state of ['철회됨', '미확인', '']) {
    const text = `# 결정\n\n## DEC-0001: 포트\n\n${state ? `- 상태: ${state}\n` : ''}- 규칙: 포트 서버는 4310\n`;
    const r = context('포트 서버는?', [{ path: 'docs/ai/decisions.md', text }]);
    assert.equal(r.result, 'insufficient_evidence', state || '상태 줄 없음');
    assert.match(r.related[0]!.why, /상태 미확인/);
  }
  const host = context('서버 가드는 어디에?', files);
  const d2 = host.evidence.find(e => e.id === 'DEC-0002');
  assert.ok(d2, 'DEC-0003 says nothing about the guard, so DEC-0002 answers with its state line');
  assert.equal(d2.state, '일부 대체됨');
});

test('Codex Q2 convention: a "- 유지:" line comes back as the scope that still holds', () => {
  const text = '# 결정\n\n## DEC-0003: 새 배치\n\n- 상태: 유효\n- 대체 대상: [DEC-0002](#dec-0002-이관)\n- 규칙: 배치는 server 폴더\n\n## DEC-0002: 이관\n\n- 상태: 일부 대체됨\n- 유지: 가드, 같은 포트 병합\n- 대체: 패키지 배치 → DEC-0003\n- 규칙: 가드는 입구 한 곳\n';
  const r = context('가드는 어디에?', [{ path: 'docs/ai/decisions.md', text }]);
  assert.equal(r.evidence[0]!.keep, '가드, 같은 포트 병합');
  const tc = context('배치 규칙은?', [{ path: 'docs/ai/decisions.md', text }]);
  assert.ok(tc.history.some(h => h.kind === 'replaces' && h.id === 'DEC-0002'), 'a #dec-… anchor link resolves to that DEC');
  assert.deepEqual(tc.diagnostics, []);
});

test('Codex Q4: the verdict does not depend on the limit; unknown replacement targets are diagnostics', () => {
  const cycle = '# 결정\n\n## DEC-0001: 가\n\n- 상태: 유효\n- 대체 대상: DEC-0002\n- 규칙: 포트 서버 4310\n\n## DEC-0002: 나\n\n- 상태: 유효\n- 대체 대상: DEC-0001\n- 규칙: 포트 서버 4311\n';
  const spec = { path: 'docs/a.md', text: '# A\n\n## 포트\n\n- 포트 서버 규칙: 포트 서버는 4310, 포트 서버 포트 서버.\n' };
  for (const limit of [1, 3]) assert.equal(context('포트 서버 규칙', [spec, { path: 'docs/ai/decisions.md', text: cycle }], { limit }).result, 'conflict', `limit ${limit}`);
  const dangling = '# 결정\n\n## DEC-0005: 다\n\n- 상태: 유효\n- 대체 대상: DEC-0099\n- 규칙: 로그는 .local에\n';
  const r = context('로그 규칙', [{ path: 'docs/ai/decisions.md', text: dangling }]);
  assert.equal(r.result, 'supported');
  assert.deepEqual(r.diagnostics, ['DEC-0005의 대체 대상 DEC-0099을(를) 찾지 못함']);
});

test('Codex Q1: plan, example and test sections pass their role down to subsections', () => {
  const doc = { path: 'docs/b.md', text: '# B\n\n## 6. 계획\n\n### Next\n\n- 우주정거장 연동을 한다.\n\n## 5. 인수 시험 (1단계)\n\n| 질문 | 기대 |\n| --- | --- |\n| 화성 기지는? | 근거 |\n\n## 3. 1단계 동작\n\n- 화성 기지 버튼을 둔다.\n' };
  assert.equal(context('우주정거장 연동', [doc]).result, 'insufficient_evidence');
  const mars = context('화성 기지', [doc]);
  assert.deepEqual(mars.evidence.map(e => e.section), ['3. 1단계 동작'], '"1단계" in a title is not a plan; the test table is not evidence');
  assert.ok(mars.related.some(x => x.why === '예시·시험·변경 이력 절'));
});

test('Codex Q5: the asked-for kind of answer and words no candidate contains decide insufficiency', () => {
  const port = { path: 'docs/c.md', text: '# C\n\n## 포트\n\n- TC 서버 포트는 4310이다.\n- Safe-room 문서는 Git에 보관한다.\n' };
  const who = context('TC 서버의 포트 변경 승인자는 누구야?', [port, { path: 'docs/ai/tasks/REQ-0001/README.md', text: '# 평가\n\n- 포트 변경 승인자는 누구야? → 근거 없음\n' }]);
  assert.equal(who.result, 'insufficient_evidence');
  assert.deepEqual(who.missing, ['변경', '승인자'], 'reported, and a word found only in a task record does not count');
  assert.equal(who.asks, 'person');
  assert.equal(context('packages/tc-old 위치는?', [port]).result, 'insufficient_evidence', 'a missing identifier blocks the answer');
  const years = context('Safe-room은 문서를 몇 년 보관해?', [port]);
  assert.equal(years.asks, 'duration');
  assert.equal(years.result, 'insufficient_evidence');
  assert.match(years.related[0]!.why, /물은 답의 종류\(duration\)/);
  assert.equal(context('서버코드 위치', [{ path: 'docs/d.md', text: '# D\n\n## 위치\n\n- 서버 코드 위치는 server 폴더.\n' }]).result, 'supported', '서버코드 finds 서버 코드');
  const folders = { path: 'docs/s.md', text: '# S\n\n## 3. 의존 방향\n\n- server와 web은 서로 import하지 않는다.\n- 기능 폴더는 다른 기능 폴더를 import하지 않는다.\n' };
  assert.equal(context('기능 폴더끼리 서로 불러도 돼?', [folders]).evidence[0]!.line, 6, 'the line with the most question words, 기능 폴더끼리 → 기능·폴더');
});

test('Codex Q3: quote is the whole line as written; only the excerpt is cut', () => {
  const line = '- ' + '가나다 '.repeat(70) + '커밋 규칙은 문서만 담는다.';
  const r = context('커밋 규칙', [{ path: 'docs/e.md', text: `# E\n\n## 긴 줄\n\n${line}\n` }]);
  const e = r.evidence[0]!;
  assert.equal(e.quote, line);
  assert.equal(e.clipped, true);
  assert.ok(e.excerpt.includes('커밋') && e.excerpt.length <= 242);
});
// Codex long-term review (REQ-0015 resumed): wrong confident answers, reference integrity, growth over time.

test('review 3.1: a line still naming the replaced path is not current; the guard that holds stays evidence', () => {
  const text = decisions.replace('- 서버 가드: tc 서버 코드는 같은 포트에 붙인다.', '- 서버 가드: tc 서버 코드는 같은 포트에 붙인다.\n- 원본 타입 옵션은 `packages/tc/tsconfig.json`에 두고 함께 검사한다.');
  const spec = { path: 'docs/structure.md', text: '# 구조\n\n## 6. 관리\n\n- 기능 폴더는 더 엄격한 tsconfig를 가질 수 있다(`packages/server/tc/tsconfig.json`).\n' };
  const r = context('tc의 tsconfig는 어디에 둬야 해?', [{ path: 'docs/ai/decisions.md', text }, spec]);
  assert.equal(r.evidence[0]!.path + ':' + r.evidence[0]!.line, 'docs/structure.md:5');
  assert.ok(!r.evidence.some(e => e.quote.includes('packages/tc')), 'no quoted line names the replaced path: ' + JSON.stringify(r.evidence.map(e => e.quote)));
  assert.ok(r.related.some(x => x.section.startsWith('DEC-0002') && /대체된 범위\(packages\/tc\)/.test(x.why)), JSON.stringify(r.related));
  assert.ok(context('서버 가드는 어디에?', [{ path: 'docs/ai/decisions.md', text }]).evidence.some(e => e.id === 'DEC-0002'), 'the guard line names no replaced path');
});

test('review 2: a concept no candidate holds means insufficient evidence; a differently worded verb does not', () => {
  const memo = { path: 'docs/safe-room.md', text: '# Safe-room\n\n## 1. 범위\n\n- 새 메모: `data/safe-room/`, Git 추적.\n' };
  const r = context('Safe-room 메모를 암호화해?', [memo]);
  assert.equal(r.result, 'insufficient_evidence');
  assert.deepEqual(r.missing, ['암호화']);
  assert.deepEqual(terms('기능 페이지 왼쪽 사이드바는 CT와 뭐가 같아야 해?'), ['기능', '페이지', '왼쪽', '사이드바', 'CT'], '뭐가 is an asking word with its particle');
});

test('review 3.4: a deeper decisions file or a draft one never stands as, or overwrites, the project decision', () => {
  const deep = { path: 'packages/tc/docs/ai/decisions.md', text: '# 결정\n\n## DEC-0003: 하위\n\n- 상태: 유효\n- 규칙: 큐는 quartzqueue를 쓴다.\n' };
  const r = context('quartzqueue 규칙', [...files, deep]);
  assert.equal(r.result, 'insufficient_evidence', 'a reference note, not a decision');
  assert.ok(context('TC 서버 코드는 지금 어디에 둬야 해?', [...files, deep]).evidence.some(e => e.id === 'DEC-0003' && e.path === 'docs/ai/decisions.md'), 'CT DEC-0003 is still there');
  const draft = '# 결정\n\n- 상태: 초안\n\n## DEC-0001: 큐\n\n- 상태: 유효\n- 규칙: 큐는 quartzqueue를 쓴다.\n';
  const d = context('quartzqueue 규칙', [{ path: 'docs/ai/decisions.md', text: draft }]);
  assert.equal(d.result, 'insufficient_evidence');
  assert.match(d.related[0]!.why, /제안/);
});

test('review 3.4: a number defined twice keeps both (conflict, not a lost first one); replacing itself is a cycle', () => {
  const twice = '# 결정\n\n## DEC-0004: 포트\n\n- 상태: 유효\n- 규칙: quartzqueue 포트는 4310\n\n## DEC-0004: 다시\n\n- 상태: 유효\n- 규칙: 로그는 .local\n';
  const r = context('quartzqueue 포트', [{ path: 'docs/ai/decisions.md', text: twice }]);
  assert.equal(r.result, 'conflict');
  assert.equal(r.conflicts[0]!.items.length, 2);
  const self = '# 결정\n\n## DEC-0005: 큐\n\n- 상태: 유효\n- 대체 대상: DEC-0005\n- 규칙: quartzqueue 사용\n';
  assert.match(context('quartzqueue', [{ path: 'docs/ai/decisions.md', text: self }]).conflicts[0]!.why, /순환.*DEC-0005 → DEC-0005/);
});

test('review 3.3: an original\'s "## DEC-0001 — title" is a decision; "대체 대상: 없음. DEC-0001…" replaces nothing; missing targets are named', () => {
  const legacy = '# 결정 사항\n\n## DEC-0001 — DB 보완 범위\n\n- 상태: 유효\n- 대체 대상: 없음\n- 근거: REQ-0017 사용자 답변.\n- 규칙: 첫 대상은 PostgreSQL.\n\n## DEC-0002 — 구현 보류\n\n- 상태: 유효\n- 대체 대상: 없음. DEC-0001의 기능 범위는 유지한다.\n- 근거: REQ-0099.\n- 규칙: PostgreSQL 연결은 보류.\n';
  const r = context('PostgreSQL 규칙의 근거', [{ path: 'docs/legacy/tc-to-json/docs/ai/decisions.md', text: legacy }, { path: 'docs/legacy/tc-to-json/docs/ai/tasks/REQ-0017/README.md', text: '# REQ-0017\n' }], { intent: 'history', limit: 5 });
  assert.deepEqual(r.evidence.map(e => e.id).sort(), ['tc-to-json:DEC-0001', 'tc-to-json:DEC-0002']);
  assert.ok(r.history.some(h => h.kind === 'basis' && h.id === 'REQ-0017'));
  assert.ok(!r.history.some(h => h.kind === 'replaces'), 'an explanation after 없음 is no replacement');
  assert.ok(r.diagnostics.includes('tc-to-json:DEC-0002의 근거 REQ-0099 작업 문서가 없음'), JSON.stringify(r.diagnostics));
  const cites = context('quartzqueue 규칙', [{ path: 'docs/ai/decisions.md', text: decisions }, { path: 'docs/q.md', text: '# Q\n\n## 큐\n\n- quartzqueue 규칙은 DEC-0042를 따른다.\n' }]);
  assert.deepEqual(cites.diagnostics, ['docs/q.md의 큐이(가) 적은 DEC-0042이(가) 결정 파일에 없음']);
});

test('review 3.3: a repeated heading is opened by its own anchor (책임, 책임-1)', () => {
  const doc = { path: 'docs/r.md', text: '# R\n\n## 책임\n\n- 첫째.\n\n## 책임\n\n- 둘째 quartzqueue.\n' };
  const e = context('quartzqueue', [doc]).evidence[0]!;
  assert.equal(e.anchor, '책임-1');
  assert.match(documentOf(doc, e.anchor).text, /둘째/);
  assert.match(documentOf(doc, '책임').text, /첫째/);
});

test('review 3.4: a renamed rule A → B → C points from the old name to what holds now, without answering from it', () => {
  const chain = '# 결정\n\n## DEC-0003: C\n\n- 상태: 유효\n- 대체 대상: DEC-0002\n- 규칙: 대기열은 zebraqueue.\n\n## DEC-0002: B\n\n- 상태: 대체됨\n- 대체 대상: DEC-0001\n- 규칙: 대기열은 yakqueue.\n\n## DEC-0001: A\n\n- 상태: 대체됨\n- 규칙: 대기열은 quartzqueue.\n';
  const r = context('quartzqueue 대기열', [{ path: 'docs/ai/decisions.md', text: chain }]);
  assert.equal(r.result, 'insufficient_evidence');
  assert.ok(r.diagnostics.includes('DEC-0001은(는) 대체됨: DEC-0001(대체됨) → DEC-0002(대체됨) → DEC-0003(유효)'), JSON.stringify(r.diagnostics));
});

test('review 6.3: asking what first made something answers with the decision that introduced it', () => {
  const text = '# 결정\n\n## DEC-0010: 공통 조회\n\n- 상태: 유효\n- 근거: [REQ-0014](tasks/REQ-0014/README.md)\n- 변경 내용: Safe-room 조회 근거 작업 근거 작업.\n\n## DEC-0008: Safe-room 보조 기능\n\n- 상태: 유효\n- 근거: [REQ-0010](tasks/REQ-0010/README.md)\n- 변경 내용: Safe-room을 둔다.\n';
  const tasks = ['REQ-0014', 'REQ-0010'].map(n => ({ path: `docs/ai/tasks/${n}/README.md`, text: `# ${n}\n` }));
  const r = context('Safe-room을 만든 근거 작업은?', [{ path: 'docs/ai/decisions.md', text }, ...tasks], { intent: 'history' });
  assert.equal(r.evidence[0]!.id, 'DEC-0008');
});

test('REQ-0031: rewording a question never turns a concept into a verb; each evidence names the question words it lacks', () => {
  const memo = { path: 'docs/safe-room.md', text: '# Safe-room\n\n## 1. 범위\n\n- Safe-room 새 메모: `data/safe-room/`에 저장, Git 추적.\n' };
  for (const q of ['Safe-room 메모 암호화는?', 'Safe-room 메모 암호화도 돼?', 'Safe-room 메모 저장 암호화는?', 'Safe-room 결제는?', 'Safe-room 메모 암호화']) assert.equal(context(q, [memo]).result, 'insufficient_evidence', q);
  for (const q of ['Safe-room 메모를 저장하면 어디에?', 'Safe-room 새 메모를 만들면 어디에 저장돼?', 'Safe-room 메모를 옮겨도 돼?']) assert.equal(context(q, [memo]).result, 'supported', q);
  // Another spec holds the word: the memo rule is still found, but says 암호화 is not in it (Insight 001's counter-example).
  const tc = { path: 'docs/tc.md', text: '# TC\n\n## 1. 전송\n\n- TC 전송은 TLS로 암호화한다.\n' };
  const r = context('Safe-room 개인 메모를 암호화해?', [memo, tc, { path: 'docs/x.md', text: '# X\n\n- 개인 설정.\n' }]);
  assert.deepEqual(r.evidence.find(e => e.path === 'docs/safe-room.md')!.absent, ['암호화'], '개인 ends in ㄴ and is taken for a verb form (known limit), so it is not named');
});

test('REQ-0032: an unrelated paragraph in the same section cannot hide a missing term', () => {
  const file = { path: 'docs/storage.md', text: '# Safe-room 메모\n\nSafe-room 메모는 폴더에 저장한다.\n\nTC 전송 암호화는 별도 사양을 따른다.' };
  const result = context('Safe-room 메모 암호화는?', [file]);
  assert.equal(result.reviewRequired, true);
  assert.deepEqual(result.evidence[0]!.absent, ['암호화']);
  assert.deepEqual(result.evidence[0]!.sectionOnly, ['암호화']);
});
