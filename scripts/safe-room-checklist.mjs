// Public, fictional scenario. No provider is constructed and no network operation is needed.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../packages/server/safe-room/git.ts';
import { Vault } from '../packages/server/safe-room/vault.ts';
import { createTrace } from '../packages/server/safe-room/trace.ts';
import { parseConfig } from '../packages/server/tc/config.ts';
import { JsonStore } from '../packages/server/tc/store.ts';
import { changes, markdown } from '../packages/shared/safe-room/checklist.ts';

const root = await mkdtemp(join(tmpdir(), 'qa-checklist-'));
try {
  await git(root, ['init', '-q']);
  const vault = new Vault(root);
  const cfg = parseConfig({ provider: { type: 'file', path: 'demo.json' },
    sheet: 'Demo', headerRow: 1, idColumn: 'ID', axes: [], dataDir: 'cases' }, root);
  const store = new JsonStore(cfg.sources[0].dataDir);
  const trace = createTrace(root);
  const path = 'policy.md';
  const call = (action, input = {}) => trace(cfg, { action, path, ...input });
  const old = '# 저장 규칙\n- FR-1 충돌 시 저장 중단\n- FR-2 제목 검색\n- FR-3 복구 안내';
  const revised = old.replace('저장 중단', '저장 중단 및 초안 보존');
  const finding = '두 창에서 같은 문서를 저장하면 초안이 사라진다.';
  await writeFile(join(root, path), old);
  await writeFile(join(root, 'review.md'), finding);
  const save = { ID: 'SAVE-1', '사전 조건': '같은 문서를 두 창에서 열기', 동작: '첫 창 저장 후 두 번째 창 저장', '기대 결과': '저장 중단' };
  await store.write(save.ID, save);
  await store.write('FIND-1', { ID: 'FIND-1', '사전 조건': '제목이 있는 문서', 동작: '제목 검색', '기대 결과': '문서 표시' });
  async function bind(id, line, uid) {
    const r = await call('inspect');
    const tc = r.cases.find(c => c.id === id);
    await call('bind', { ...tc, hash: r.hash, line, uid });
  }
  async function draft(action = 'preview', input = {}) {
    return (await call(action, { hash: (await vault.read(path)).hash, ...input })).preview;
  }
  await bind('SAVE-1', 2);
  await bind('FIND-1', 3);
  const first = await draft();
  assert.deepEqual(first, await draft());
  const memo = '두 창의 입력값을 다르게 준비한다.';
  const saved = await draft('saveDraft', { token: first.token, memo });
  const publicSample = process.argv.includes('--markdown');
  if (!publicSample) console.log('1. 검수 ·', finding);
  await writeFile(join(root, path), revised);
  const endpoint = async (path, quote) => ({ path, quote, anchor: '', hash: (await vault.read(path)).hash });
  await vault.addReason('초안 유실 검수 후 보존 조건 추가', await endpoint(path, '초안 보존'),
    await endpoint('review.md', finding), { kind: 'related', origin: 'manual' });
  const impact = (await call('inspect')).impacts.filter(i => i.reasons.length);
  assert.deepEqual(impact.map(i => i.id), ['SAVE-1']);
  if (!publicSample) console.log('2. 정책 수정 · 재검토 SAVE-1, 영향 없음 FIND-1');
  const pending = await draft();
  assert.match(markdown(pending.next), /재검토 · Demo \/ SAVE-1/);
  await store.write(save.ID, { ...save, '기대 결과': '저장 중단 및 초안 보존' });
  await assert.rejects(draft('saveDraft', { token: pending.token, memo }));
  if (!publicSample) console.log('3. 이전 미리보기 저장 거부 · 버전 1 보존');
  // Simulate the reviewer choosing the revised clause and updated case explicitly.
  await bind('SAVE-1', 2, impact[0].uid);
  const reviewed = await draft();
  const delta = changes(saved.saved, reviewed.next);
  assert.ok(delta.every(d => !JSON.stringify(d).includes('FIND-1')));
  assert.match(markdown(reviewed.next), /FR-3 복구 안내/);
  assert.equal(reviewed.next.memo, memo);
  assert.deepEqual(reviewed, await draft());
  const updated = await draft('saveDraft', { token: reviewed.token, memo: reviewed.next.memo });
  assert.equal(updated.revision, 2);
  assert.equal(await readFile(join(root, path), 'utf8'), revised);
  const output = markdown(updated.saved);
  assert.equal(output, markdown((await draft()).next));
  const sample = markdown({ ...updated.saved, rows: updated.saved.rows.filter(row => row.key !== 'source')
    .map(row => ({ ...row, text: row.text.split('\n').filter(line => !line.startsWith('[')).join('\n') })) });
  assert.doesNotMatch(sample, /(?:[a-z]:[\\/]|https?:|\/safe-room|\/tc\?|\.md\b|@|[a-f0-9]{32,})/i);
  assert.ok(!sample.includes(root));
  if (publicSample) {
    process.stdout.write(sample);
  } else {
  console.log('4. 검토 후 재생성 · 변경 근거 추가, SAVE-1 갱신, FR-3 공백, 수기 메모 보존');
  for (const d of delta) for (const [sign, value] of [['−',d.before],['+',d.after]]) {
    if (value) console.log(sign, value.split('\n').filter(l => !l.startsWith('[')).join('\n'));
  }
  console.log('5. 동일 입력 재생성 일치 · 시연용 가상 자료, 실제 제품 실행 기록 없음');
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
