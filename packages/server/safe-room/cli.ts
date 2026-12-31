import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPolicy } from './policy.ts';
import { compareFeedback, evaluateFeedback, formatComparison, formatFeedback } from './feedback.ts';
import { parseArgs } from 'node:util';
import { ROLE_LABEL } from '@control-tower/shared/safe-room/links.ts';
import type { ContextResult } from '@control-tower/shared/safe-room/context.ts';
import { Vault, VaultError } from './vault.ts';

// pnpm safe-room …: the same read-only lookup as GET /api/safe-room/context and /document, without the server,
// so an agent (Claude, Codex) and the screen quote the same originals.

const USAGE = `사용법:
  pnpm safe-room context "<질문>" [--intent current|history|all] [--limit 1~10] [--json]
  pnpm safe-room doc <vault 경로> [--section <절 앵커>] [--json]
  pnpm safe-room eval [--json]
  pnpm safe-room feedback [평가.json] [--policy 기준.json] [--compare 실험.json] [--json]

context: 열린 문서 없이 질문해 근거(원문 줄·해시)·배경·관련 후보·충돌을 받습니다. 요약은 만들지 않습니다.
doc: 문서 하나(또는 그 절)의 원문과 해시를 받습니다. 근거를 인용하기 전에 해시가 같은지 다시 확인하세요.
eval: eval.json의 고정 문항을 지금 문서로 채점합니다(결과·근거 경로·인용 줄·배경 번호). 알려진 실패(known)만 남으면 0으로 끝납니다(verify 등록).`;

type Hit = { path: string; has: string };
type Case = { id: string; q: string; intent?: string; result?: ContextResult['result']; top?: number; hit?: Hit[]; not?: Hit[]; ids?: string[]; known?: string };

/** One fixed question graded against the answer: why it failed, or '' when it passed. */
export function grade(c: Case, r: ContextResult): string {
  const want = c.result ?? 'supported';
  if (r.result !== want) return `결과 ${r.result} (기대 ${want})`;
  const top = r.evidence.slice(0, c.top ?? 3);
  const has = (h: Hit) => top.findIndex(e => e.path === h.path && e.quote.includes(h.has));
  if (c.hit && !c.hit.some(h => has(h) >= 0)) return `상위 ${top.length}개 인용에 기대 원문 없음: ${top.map(e => `${e.path}:${e.line}`).join(', ') || '(근거 없음)'}`;
  const bad = c.not?.find(h => has(h) >= 0);
  if (bad) return `인용하면 안 되는 줄이 근거에 있음: ${bad.path} "${bad.has}"`;
  const seen = new Set([...top.map(e => e.id), ...r.history.filter(h => top.some(e => (e.id ?? e.section) === h.of)).map(h => h.id)]);
  const lost = c.ids?.filter(i => !seen.has(i)) ?? [];
  return lost.length ? `상위 ${top.length}개 근거·배경에 ${lost.join(', ')} 없음` : '';
}

const KIND = { 'replaced-by': '로 대체됨', replaces: '을(를) 대체함', basis: '의 근거 작업', cited: '이(가) 적은 번호' } as const;

function show(r: ContextResult): string {
  const out = [`질문: ${r.question}`, `검색어: ${r.terms.join(' · ') || '(없음)'} · 목적: ${r.intent}`];
  const verdict = { supported: `근거 ${r.evidence.length}개${r.truncated ? '(더 있음, --limit로 늘리기)' : ''}`, insufficient_evidence: '근거 부족: 이 질문에 답하는 현행 원문을 찾지 못함', conflict: '충돌: 아래 원문들이 함께 성립하지 않음' }[r.result];
  out.push(`결과: ${r.result} — ${verdict}`, `기준: ${r.basis.head ? `HEAD ${r.basis.head.slice(0, 7)}` : 'Git 정보 없음'}${r.basis.uncommitted.length ? ` · 미커밋 근거 문서: ${r.basis.uncommitted.join(', ')}` : ''}`);
  if (r.asks) out.push(`물은 답의 종류: ${r.asks} (인용 줄에 그 답이 있을 때만 근거)`);
  if (r.missing.length) out.push(`근거가 될 문서에 없는 낱말: ${r.missing.join(', ')}`);
  for (const x of r.diagnostics) out.push(`진단: ${x}`);
  for (const c of r.conflicts) { out.push('', `충돌: ${c.why}`); for (const i of c.items) out.push(`  - ${i.id} ${i.path}#${i.anchor}: ${i.line}`); }
  if (r.evidence.length) out.push('', '근거');
  r.evidence.forEach((e, i) => {
    out.push(`${i + 1}. [${ROLE_LABEL[e.role]}] ${e.section}${e.state ? ` [${e.state}]` : ''}${e.source !== 'control-tower' ? ` (원본 ${e.source})` : ''}`);
    out.push(`   ${e.path}${e.anchor ? '#' + e.anchor : ''}:${e.line}`, `   > ${e.quote}`);
    if (e.state && e.state !== '유효' && e.status) out.push(`   상태: ${e.status}`);
    if (e.sectionOnly.length) out.push('   같은 절에서만 발견: ' + e.sectionOnly.join(', '));
    if (e.keep) out.push(`   유지: ${e.keep}`);
    if (e.absent.length) out.push(`   검토 필요: 인용 줄에 없는 질문 낱말: ${e.absent.join(', ')}`);
    out.push(`   sha256 ${e.contentHash}`);
  });
  if (r.history.length) { out.push('', '배경'); for (const h of r.history) out.push(`- ${h.of}${KIND[h.kind]}: ${h.id} ${h.title} (${h.path}${h.anchor ? '#' + h.anchor : ''})`); }
  if (r.related.length) { out.push('', '관련(근거 아님)'); for (const x of r.related) out.push(`- [${ROLE_LABEL[x.role]}] ${x.path}${x.anchor ? '#' + x.anchor : ''} — ${x.why}`); }
  return out.join('\n');
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { policy: { type: 'string' }, compare: { type: 'string' }, intent: { type: 'string' }, limit: { type: 'string' }, section: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const [cmd, ...rest] = positionals;
  const vault = new Vault(fileURLToPath(new URL('../../../', import.meta.url)));
  if (cmd === 'feedback' && rest.length <= 1) {
    const input = readFileSync(rest[0] ?? new URL('./feedback.json', import.meta.url), 'utf8');
    const policy = loadPolicy(values.policy);
    if (values.compare !== undefined) {
      const comparison = compareFeedback(JSON.parse(input), policy, loadPolicy(values.compare));
      console.log(values.json ? JSON.stringify(comparison, null, 2) : formatComparison(comparison));
      return 0;
    }
    const report = evaluateFeedback(JSON.parse(input), policy);
    console.log(values.json ? JSON.stringify(report, null, 2) : formatFeedback(report));
    return 0;
  }
  if (cmd === 'context' && rest.length) {
    const r = await vault.context(rest.join(' '), { intent: values.intent, limit: values.limit });
    console.log(values.json ? JSON.stringify(r, null, 2) : show(r));
    return 0;
  }
  if (cmd === 'eval' && !rest.length) {
    const cases = (JSON.parse(readFileSync(new URL('./eval.json', import.meta.url), 'utf8')) as { questions: Case[] }).questions;
    const rows = [];
    for (const c of cases) rows.push({ id: c.id, q: c.q, known: c.known, fail: grade(c, await vault.context(c.q, { intent: c.intent })) });
    // A known failure (written in eval.json with its reason) is shown but does not fail verify; any other failure does.
    const broken = rows.filter(r => r.fail && !r.known);
    if (values.json) console.log(JSON.stringify(rows, null, 2));
    else {
      for (const r of rows) {
        const mark = !r.fail ? (r.known ? '✓ (알려진 실패였음: eval.json의 known을 지우세요)' : '✓') : r.known ? '△ 알려진 실패' : '✗';
        console.log(`${mark} ${r.id} ${r.q}${r.fail ? `
    ${r.fail}${r.known ? ` — ${r.known}` : ''}` : ''}`);
      }
      console.log(`
${rows.filter(r => !r.fail).length}/${rows.length} 통과, 알려진 실패 ${rows.filter(r => r.fail && r.known).length}, 새 실패 ${broken.length}`);
    }
    return broken.length ? 1 : 0;
  }
  if (cmd === 'doc' && rest.length === 1) {
    const d = await vault.document(rest[0]!, values.section);
    if (values.json) console.log(JSON.stringify(d, null, 2));
    else console.log(`${d.path}${d.anchor ? '#' + d.anchor : ''} [${ROLE_LABEL[d.role]}] sha256 ${d.contentHash}\n\n${d.text || `(절 ${values.section}을 찾지 못함)`}`);
    return d.text ? 0 : 1;
  }
  console.log(USAGE);
  return 1;
}

main().then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof VaultError ? `오류: ${error.message}` : error);
  process.exitCode = 1;
});
