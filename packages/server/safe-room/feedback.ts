import { defaultPolicy, parsePolicy, type Policy } from '@control-tower/shared/safe-room/policy.ts';
import { applyCorrections, classify, labels, setCategory, type Feedback, type Category } from '@control-tower/shared/safe-room/catalog.ts';
import { LINKS_NOTE, tagsOf } from '@control-tower/shared/safe-room/links.ts';
import { LINKS_HEAD, MAX_QUOTE, reasonsOf, reasonText } from '@control-tower/shared/safe-room/reasons.ts';

import { suggestionReport } from './suggestions.ts';

type Step = {
  id: string;
  put?: Record<string, string>;
  reject?: string;
  penalize?: string;
  undo?: string;
  approve?: { target: string; from: string; to: string };
  relevant?: string[] | null;
  category?: Category;
};
type Scenario = { source: string; steps: Step[] };
const modes = ['fixed', 'adjusted'] as const;
const categories = Object.keys(labels) as Category[];

function check(ok: unknown, id: string): asserts ok {
  if (!ok) throw new Error('평가 입력 오류: ' + id);
}

const cutoff = 5;
function replay({ source, steps }: Scenario, policy: Policy) {
  const rankingPolicy = { ...policy, limit: Math.max(cutoff, policy.limit) };
  const docs = new Map<string, string>();
  const rejected = new Map<string, Feedback>();
  const approved = new Set<string>();
  let links = LINKS_HEAD;
  check(Array.isArray(steps) && steps.length, 'steps');
  return steps.map((step: Step) => {
    const { id, put = {}, reject, undo, approve, relevant, category } = step;
    check(typeof id === 'string' && id.trim() && put && typeof put === 'object' && !Array.isArray(put), 'id/put');
    check(Object.keys(step).every(k => ['id','put','reject','penalize','undo','approve','relevant','category'].includes(k)), id);
    for (const [path, text] of Object.entries(put)) {
      check(path.endsWith('.md') && path !== LINKS_NOTE && typeof text === 'string', id);
      docs.set(path, text);
    }
    check(docs.has(source) && [reject, undo, approve].filter(x => x !== undefined).length <= 1, id);
    const peer = (p: string) => p !== source && docs.has(p) && !approved.has(p);
    check(step.penalize === undefined || reject !== undefined, id);
    if (reject !== undefined) {
      check(peer(reject) && !rejected.has(reject), id);
      if (step.penalize === undefined) rejected.set(reject, { path: reject });
      else {
        const snapshot = [...docs].map(([path, text]) => ({ path, text }));
        if (approved.size) snapshot.push({ path: LINKS_NOTE, text: links });
        const report = suggestionReport(source, snapshot, [...rejected.values()]);
        const options = report.items.find(s => s.to.path === reject)?.options.filter(o => o.label === step.penalize);
        check(options?.length === 1, id);
        rejected.set(reject, { path: reject, penalty: options[0] });
      }
    }
    if (undo !== undefined) check(rejected.delete(undo), id);
    if (approve !== undefined) {
      const { target, from, to } = approve;
      check(peer(target) && typeof from === 'string' && typeof to === 'string' && from.trim() && to.trim()
        && from.length <= MAX_QUOTE && to.length <= MAX_QUOTE
        && docs.get(source)!.includes(from) && docs.get(target)!.includes(to), id);
      links += reasonText('평가 연결', { path: source, anchor: '', quote: from },
        { path: target, anchor: '', quote: to }, '2000-01-01');
      approved.add(target);
      rejected.delete(target);
    }
    // null = unknown, [] = explicitly no relevant document. Never expose judgments to ranking.
    check(relevant == null || (Array.isArray(relevant) && relevant.every(p => peer(p) && !rejected.has(p))), id);
    check(category === undefined || categories.includes(category), id);
    const files = [...docs].map(([path, text]) => ({
      path, text: path === source && category ? setCategory(text, 'auto') : text
    }));
    const notes = files.map(({path, text}) => ({ path, text, tags: tagsOf(text), classification: classify(path, text) }));
    const target = notes.find(n => n.path === source)!;
    if (category) check(!target.classification.manual, id);
    const original = target.classification.category;
    applyCorrections(notes, policy);
    if (approved.size) files.push({ path: LINKS_NOTE, text: links });
    if (approve) {
      const saved = reasonsOf(files).find(r => r.from.path === source && r.to.path === approve.target);
      check(saved?.from.state === 'ok' && saved.to.state === 'ok', id);
    }
    function run(mode: typeof modes[number]) {
      const ranked = suggestionReport(source, files, [...rejected.values()], mode, rankingPolicy).items
        .map(s => ({ path: s.to.path, score: s.score, adjustment: s.adjustment, signals: s.reasons }));
      const top = ranked.slice(0, cutoff);
      const visible = ranked.slice(0, policy.limit);
      const position = top.findIndex(item => relevant?.includes(item.path));
      return { top, visible, rank: position < 0 ? null : position + 1,
        predicted: mode === 'fixed' ? original : target.classification.category };
    }
    return { id, source, relevant: relevant ?? null, category: category ?? null,
      fixed: run('fixed'), adjusted: run('adjusted') };
  });
}

export function evaluateFeedback(input: Scenario[], config = defaultPolicy) {
  const policy = parsePolicy(config);
  check(Array.isArray(input) && input.length, 'scenarios');
  const rows = input.flatMap(scenario => replay(scenario, policy));
  check(new Set(rows.map(r => r.id)).size === rows.length, '중복 id');
  const scored = rows.filter(r => r.relevant?.length);
  const empty = rows.filter(r => r.relevant?.length === 0);
  const classified = rows.filter(r => r.category);
  function metrics(mode: typeof modes[number]) {
    const hits = scored.filter(r => r[mode].rank !== null).length;
    const reciprocal = scored.reduce((sum, r) => sum + 1 / (r[mode].rank ?? Infinity), 0);
    const confusion = categories.map(actual => categories.map(predicted =>
      classified.filter(r => r.category === actual && r[mode].predicted === predicted).length));
    const visibleHits = scored.filter(r => r[mode].visible.some(t => r.relevant!.includes(t.path))).length;
    return { hits, visibleHits, hitAt5: scored.length ? hits / scored.length : null,
      mrrAt5: scored.length ? reciprocal / scored.length : null,
      falseOffers: empty.filter(r => r[mode].top.length).length,
      errors: classified.filter(r => r.category !== r[mode].predicted).length, confusion };
  }
  const lost = scored.filter(r => r.fixed.rank && !r.adjusted.rank).map(r => r.id);
  const gained = scored.filter(r => !r.fixed.rank && r.adjusted.rank).map(r => r.id);
  return { policy, cutoff, scored: scored.length, noAnswer: empty.length, unjudged: rows.length - scored.length - empty.length,
    classified: classified.length, categories, fixed: metrics('fixed'), adjusted: metrics('adjusted'), lost, gained, rows };
}

export function formatFeedback(r: ReturnType<typeof evaluateFeedback>) {
  const out = ['정책 ' + r.policy.name + ' · 표시 상한 ' + r.policy.limit, '시점별 비교 · 정답 있음 ' + r.scored + ' · 정답 없음 ' + r.noAnswer + ' · 미판정 ' + r.unjudged];
  for (const mode of modes) {
    const m = r[mode];
    out.push(mode + ' 적중@5 ' + m.hits + '/' + r.scored + ' · MRR@5 ' + (m.mrrAt5?.toFixed(3) ?? '—')
      + ' · 표시 범위 적중 ' + m.visibleHits + '/' + r.scored + ' · 무정답 추천 ' + m.falseOffers + '/' + r.noAnswer + ' · 분류 오류 ' + m.errors + '/' + r.classified);
  }
  out.push('상위 5개에서 탈락 ' + (r.lost.join(', ') || '없음') + ' · 진입 ' + (r.gained.join(', ') || '없음'));
  for (const row of r.rows) {
    const detail = (m: typeof modes[number]) => (row.relevant === null ? '미판정' : !row.relevant.length ? '무정답'
      : row[m].rank ? row[m].rank + '위' : '미적중') + ' ' + labels[row[m].predicted]
      + ' [' + row[m].top.map(t => t.path + '(' + t.score + ')').join(', ') + ']';
    out.push(row.id + ' ' + detail('fixed') + ' → ' + detail('adjusted'));
  }
  return out.join('\n');
}

export function compareFeedback(input: Scenario[], base: Policy, experiment: Policy) {
  const before = evaluateFeedback(input, base);
  const after = evaluateFeedback(input, experiment);
  const worse: string[] = [], better: string[] = [], newErrors: string[] = [], corrected: string[] = [];
  before.rows.forEach((row, i) => {
    const a = row.adjusted, b = after.rows[i].adjusted;
    const first = a.rank ?? Infinity, next = b.rank ?? Infinity;
    if (next > first) worse.push(row.id);
    if (next < first) better.push(row.id);
    if (row.category && a.predicted !== b.predicted) {
      if (a.predicted === row.category) newErrors.push(row.id);
      if (b.predicted === row.category) corrected.push(row.id);
    }
  });
  return { before, after, worse, better, newErrors, corrected };
}

export function formatComparison(r: ReturnType<typeof compareFeedback>) {
  const ids = (list: string[]) => list.join(', ') || '없음';
  return [formatFeedback(r.before), formatFeedback(r.after),
    '보정 순위 하락 ' + ids(r.worse) + ' · 상승 ' + ids(r.better),
    '분류 신규 오류 ' + ids(r.newErrors) + ' · 해소 ' + ids(r.corrected)].join('\n');
}
