import { createHash } from 'node:crypto';
import { blocks, findIds, headings, isDecisionsFile, LINKS_NOTE, plain, projectRoot, resolveId, roleOf, withoutCode, ROLE_LABEL, type Block, type NoteRole } from '@control-tower/shared/safe-room/links.ts';
import type { ContextResult, Conflict, DocumentResult, Evidence, HistoryItem, Intent, Related } from '@control-tower/shared/safe-room/context.ts';
import { reasonsOf, relationLabel, type ReasonLink } from '@control-tower/shared/safe-room/reasons.ts';
import { decisionsOf, type Decision, type Doc } from './passages.ts';

// The shared lookup (REQ-0014, docs/safe-room-ssot.md; judging fixed in REQ-0015 after Codex's review):
// a question in, the original passages that answer it out. It never writes a summary, never settles a disagreement
// by score, and says when evidence is missing or conflicts.

type File = { path: string; text: string };
/** A section of a note (or one whole decision) scored as one unit. `aside` says why it is not a current rule, if so. */
type Unit = { doc: Doc; role: NoteRole; section: string; anchor: string; blocks: Block[]; text: string; decision?: Decision; aside: string | null; hash: string };
type Asks = ContextResult['asks'];

const PARTICLES = ['으로', '에서', '에게', '까지', '부터', '끼리', '은', '는', '이', '가', '을', '를', '에', '의', '로', '도', '만', '와', '과'];
// Verb endings come off only the question's last two Korean words (the verb and its helper come last), so nouns like 언어 keep their 어.
const ENDINGS = ['해야', '해도', '해요', '되나요', '되나', '돼요', '돼', '나요', '인가요', '인가', '이야', '어야', '아야', '야', '해', '까', '지', '어', '아'];
const ASKING = new Set(['지금', '어디', '어디서', '어디에', '어떻게', '왜', '뭐', '무엇', '뭘', '어느', '언제', '누가', '누구', '몇', '얼마나', '얼마', '정말', '현재', '그럼', '좀', '무슨', '어떤', '하나', '있어', '없어', '하는', '이거', '그거', '그리고', '그런데', '알려줘', '말해줘']);
const strip = (word: string, ends: string[], min = 2) => { for (const e of ends) if (word.endsWith(e) && word.length - e.length >= min) return word.slice(0, -e.length); return word; };

// Sections that are not the current rule even inside a spec: plans, examples, tests and change logs, with every
// subsection under them (a heading's number is dropped first: "6. 단계", "5. 인수 시험 (1단계)").
const ASIDE: [RegExp, string][] = [[/^(이후|후속|범위 밖|계획|단계)(\s|$|\()/, '앞으로의 계획 절'], [/^(인수 시험|시험|예시|시연|첫 시연|변경 이력)(\s|$|\()/, '예시·시험·변경 이력 절']];
const asideOf = (trail: string[]) => {
  for (const title of trail) for (const [re, why] of ASIDE) if (re.test(title.replace(/^[\d.-]+\s*/, ''))) return why;
  return null;
};

/** Vowel (0–20) and final consonant (0 = none) of a Korean syllable. */
const jamo = (ch: string) => { const n = ch.charCodeAt(0) - 0xac00; return { vowel: Math.floor((n % 588) / 28), final: n % 28 }; };
/**
 * Verb forms the ending list cannot see. -아도/-어도 (불러도, 닫아도) loses its 도 as a particle first: the syllable before
 * it is open with ㅏㅐㅓㅔㅕㅝ, unlike 암호화도. -면 (만들면, 있으면, 하면): after ㄹ or 으·하·되, unlike 화면.
 */
function verbForm(raw: string): boolean {
  if (!/^[가-힣]{2,}$/.test(raw)) return false;
  const { vowel, final } = jamo(raw.at(-2)!);
  if (raw.endsWith('도')) return raw.length > 2 && final === 0 && [0, 1, 4, 5, 6, 14].includes(vowel);
  return raw.endsWith('면') && (final === 8 || /[으하되]면$/.test(raw));
}

/** The words a question is searched by: Latin identifiers as they are, Korean words without particles, endings or asking words. */
export const terms = (question: string): string[] => parse(question).map(t => t.word);

/**
 * Each search word, and whether it is the question's closing verb (불러도 → 불러). A verb may be worded differently in
 * the rule (import), so its absence is only reported; a 하다/되다 word (암호화해, 저장돼) names a concept and is not a verb here.
 * Only an ending makes a verb: a noun that merely lost its particle (암호화는 → 암호화) is a concept (REQ-0031, Insight 001).
 */
function parse(question: string): { word: string; verb: boolean }[] {
  const out: { word: string; verb: boolean }[] = [];
  // A command flag keeps its dashes (--only), so it is matched as the flag and not as a word inside other names.
  const found = [...question.normalize('NFC').matchAll(/-{1,2}[A-Za-z][A-Za-z0-9_-]*|[A-Za-z0-9][A-Za-z0-9_./-]*[A-Za-z0-9]|[A-Za-z0-9]|[가-힣]+/g)].map(m => m[0]);
  const korean = found.flatMap((w, i) => /^[가-힣]/.test(w) ? [i] : []);
  const tail = new Set(korean.slice(-2));
  for (const [i, raw] of found.entries()) {
    let w = raw;
    if (/^[가-힣]/.test(w)) w = strip(w, PARTICLES);
    const bare = w;
    if (tail.has(i)) w = strip(w, ENDINGS, 1);
    // An asking word keeps its particle when the rest is one letter (뭐가, 뭘): drop it by its bare form too.
    if ((w.length < 2 && !/^[A-Za-z0-9]$/.test(w)) || ASKING.has(w) || ASKING.has(strip(raw, PARTICLES, 1)) || PARTICLES.includes(w) || ENDINGS.includes(w)) continue;
    // Also a two-letter word ending in ㄴ before a noun (만든, 바꾼): a verb in modifier form. shortcut: some nouns (보안)
    // look the same and are then only reported, as before REQ-0015's review; a morphological analyser would tell them apart.
    const modifier = !tail.has(i) && /^[가-힣]{2}$/.test(raw) && (raw.charCodeAt(1) - 0xac00) % 28 === 4;
    const ended = w !== bare || verbForm(raw);
    const verb = modifier || (/면$/.test(raw) && verbForm(raw)) || (tail.has(i) && /^[가-힣]/.test(w) && ended && !/^[하해할한되돼된]/.test(raw.slice(w.length)));
    if (!out.some(o => o.word.toLowerCase() === w.toLowerCase())) out.push({ word: w, verb });
  }
  return out;
}

/** The kind of answer a question wants; its words are not searched, but the evidence must carry such an answer. */
export function asksOf(question: string): Asks {
  if (/몇\s*(년|개월|달|주|일|시간|분|초)|기간|주기/.test(question)) return 'duration';
  if (/몇\s*(개|번|명|곳|건|가지)/.test(question)) return 'count';
  if (/언제/.test(question)) return 'time';
  if (/누구|누가/.test(question)) return 'person';
  if (/얼마나|얼마/.test(question)) return 'amount';
  return null;
}
const ANSWER: Partial<Record<NonNullable<Asks>, RegExp>> = {
  duration: /\d+\s*(년|개월|달|주|일|시간|분|초)|\d+\s*(years?|months?|weeks?|days?|hours?)/i,
  count: /\d+\s*(개|번|명|곳|건|가지)/,
  time: /\d{4}-\d{2}|\d+\s*(년|월|일|시)/,
  amount: /\d/,
  person: /사용자|담당|소유자|관리자|승인|작성자|검토자|팀|님|@/,
};

const JOINED = /[A-Za-z0-9_-]/;
/**
 * How often a term occurs: Korean as a substring (or, failing that, ignoring spaces, so 서버코드 finds 서버 코드),
 * Latin case-insensitively and not inside a longer identifier.
 */
function count(text: string, term: string): number {
  if (/^[가-힣]/.test(term)) return (text.split(term).length - 1) || (text.replace(/\s+/g, '').split(term).length - 1);
  const hay = text.toLowerCase(), needle = term.toLowerCase();
  let n = 0;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
    const before = hay[at - 1], after = hay[at + needle.length];
    if ((before === undefined || !JOINED.test(before)) && (after === undefined || !JOINED.test(after))) n++;
  }
  return n;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const sourceOf = (path: string) => projectRoot(path) ? projectRoot(path).slice('docs/legacy/'.length, -1) : 'control-tower';

function units(docs: Doc[], decisions: ReadonlyMap<string, Decision>): Unit[] {
  const out: Unit[] = [];
  for (const doc of docs) {
    const role = roleOf(doc.path, doc.text);
    const hash = sha(doc.text);
    if (isDecisionsFile(doc.path)) {
      // One unit per decision; text outside any decision (the file's title and preface) is not a rule. The file's role
      // stands: a decisions file marked as a draft holds proposals, an original's holds archive.
      for (const d of decisions.values()) if (d.path === doc.path) {
        const inside = doc.blocks.filter(b => b.index >= d.section && b.index < d.end);
        out.push({ doc, role, section: `${d.id}: ${d.title}`, anchor: d.anchor, blocks: inside, text: inside.map(b => plain(b.text)).join('\n'), decision: d, aside: null, hash });
      }
      continue;
    }
    const groups = new Map<number, Block[]>();
    for (const b of doc.blocks) { const k = b.kind === 'heading' ? b.index : b.section; groups.set(k, [...(groups.get(k) ?? []), b]); }
    for (const [, list] of groups) {
      const head = list[0]!.kind === 'heading' ? list[0]! : undefined;
      // The heading as written (its number kept), not the search copy, which reads "2. " as a list marker.
      const title = head ? head.trail.at(-1)! : doc.title;
      out.push({ doc, role, section: title, anchor: head?.anchor ?? '', blocks: list, text: list.map(b => plain(b.text)).join('\n'), aside: asideOf(head?.trail ?? []), hash });
    }
  }
  return out;
}

const CURRENT_STATES = new Set(['유효', '일부 대체됨']);

/** Whether a unit can be evidence for this intent, or why not. */
function standing(u: Unit, intent: Intent): true | string {
  const history: NoteRole[] = ['task', 'session', 'archive'];
  const d = u.decision;
  if (d && intent === 'current') {
    if (d.form === 'dated') return '날짜형 결정(상태 미분류)';
    // Only a decision that says it holds is a current rule; withdrawn, unconfirmed or stateless ones are not.
    if (!CURRENT_STATES.has(d.state)) return `상태 미확인(${d.state || '상태 줄 없음'})`;
  }
  if (intent === 'all') return u.role === 'proposal' || u.role === 'reference' ? `${ROLE_LABEL[u.role]} 문서` : true;
  if (intent === 'history') return history.includes(u.role) || (d && u.role === 'decision') ? true : `${ROLE_LABEL[u.role]} 문서(이력 아님)`;
  // The note's role first (a draft is a proposal whatever its sections), then plan or example sections inside a spec.
  if (u.role !== 'knowledge' && u.role !== 'decision') return `${ROLE_LABEL[u.role]} 문서`;
  return u.aside ?? true;
}

/**
 * The line that best answers: the most question words, then the rarest of them, then a body line over the heading.
 * The quote is the whole line as written; the excerpt is what a screen shows around the first matched word.
 */
function quoteOf(u: Unit, words: string[], rarity: (w: string) => number, current = false): { quote: string; line: number; excerpt: string; clipped: boolean } {
  let best = { quote: '', line: u.blocks[0]?.line ?? 1, score: -Infinity };
  for (const b of u.blocks) b.text.split('\n').forEach((raw, i) => {
    const text = plain(raw);
    const hit = words.filter(w => count(text, w) > 0);
    // For the rule that holds now, a decision's 상태·대체 대상·근거·날짜 lines describe it rather than say it (a 대체 대상
    // line names the old path it took over), so a body line goes first, as over the heading.
    const meta = current && u.decision && /^(상태|대체 대상|근거|날짜):/.test(text);
    const score = hit.length * 100 + hit.reduce((s, w) => s + rarity(w), 0) - (b.kind === 'heading' || meta ? 50 : 0);
    if (score > best.score) best = { quote: raw.trim(), line: b.line + i, score };
  });
  const q = best.quote;
  if (q.length <= 240) return { quote: q, line: best.line, excerpt: q, clipped: false };
  const first = Math.min(...words.map(w => q.toLowerCase().indexOf(w.toLowerCase())).filter(i => i >= 0), q.length);
  const start = Math.max(0, Math.min(first - 60, q.length - 240));
  return { quote: q, line: best.line, excerpt: (start > 0 ? '…' : '') + q.slice(start, start + 240) + (start + 240 < q.length ? '…' : ''), clipped: true };
}

// Check only explicit decision references within the owning project, before any search ranking.
export function referencedConflicts(path: string, text: string, files: File[]): Conflict[] {
  const refs = findIds(withoutCode(text)).filter(i => i.kind === 'DEC');
  if (!refs.length) return [];
  const docs = files.filter(f => isDecisionsFile(f.path)).map(f => ({ ...f, title: f.path, blocks: blocks(f.text) }));
  const decisions = decisionsOf(docs, new Set(files.map(f => f.path)));
  const among = [...decisions.values()].filter(d => refs.some(i =>
    d.id === 'DEC-' + i.number && projectRoot(d.path) === (i.prefix ? 'docs/legacy/' + i.prefix + '/' : projectRoot(path))));
  return conflictsOf(docs, decisions, among);
}

function conflictsOf(docs: Doc[], decisions: ReadonlyMap<string, Decision>, among: Decision[]): Conflict[] {
  const out: Conflict[] = [];
  // One number defined twice in one decisions file (both kept by decisionsOf): never pick one of them.
  const byId = new Map<string, Decision[]>();
  for (const d of decisions.values()) if (d.form === 'dec') byId.set(d.path + ' ' + d.id, [...(byId.get(d.path + ' ' + d.id) ?? []), d]);
  for (const list of byId.values()) if (list.length > 1 && among.some(d => list.includes(d))) {
    const blocks = docs.find(x => x.path === list[0]!.path)!.blocks;
    out.push({ why: `${list[0]!.id}가 ${list[0]!.path}에 ${list.length}번 정의됨`, items: list.map(d => ({ id: d.id, path: d.path, anchor: d.anchor, line: blocks[d.section]!.text.trim() })) });
  }
  // A replacement cycle through any of the decisions in play.
  for (const start of among) {
    const path: Decision[] = [];
    const walk = (d: Decision): boolean => {
      if (path.includes(d)) return d === start;
      path.push(d);
      for (const k of d.replaces) { const next = decisions.get(k); if (next && walk(next)) return true; }
      path.pop();
      return false;
    };
    if (walk(start) && !out.some(c => c.items.some(i => i.id === start.id)))
      out.push({ why: `대체가 순환함: ${path.map(d => d.id).join(' → ')} → ${start.id}`, items: path.map(d => ({ id: d.id, path: d.path, anchor: d.anchor, line: `대체 대상: ${d.replacesLine}` })) });
  }
  return out;
}

/**
 * Answers a question from the notes, with no note open. Units (spec sections, or whole decisions) are scored by the
 * question's words (BM25-like; word rarity counted among the units that could be evidence for this intent) and need
 * at least half the words to be candidates. Only units whose role fits the intent become evidence, and only when the
 * question can be answered at all: a question word no note contains, or an asked-for kind of answer (a duration, a
 * count…) missing from the quoted line, means insufficient evidence. Conflicts are checked over every candidate
 * decision before the limit, so how many are shown never changes the verdict. A partly replaced decision whose
 * replacement also answers moves to the background.
 */
export function context(question: string, files: File[], options: { intent?: Intent; limit?: number; basis?: ContextResult['basis'] } = {}): ContextResult {
  const intent = options.intent ?? 'current', limit = Math.max(1, Math.min(options.limit ?? 3, 10));
  const words = terms(question), asks = asksOf(question);
  const notes = new Set(files.map(f => f.path));
  // The links note holds copies of other notes' passages: its reasons are used below, its text is not searched.
  const docs: Doc[] = files.filter(f => f.path !== LINKS_NOTE).map(f => ({ ...f, blocks: blocks(f.text), title: headings(f.text).find(h => h.level === 1)?.text ?? f.path.slice(f.path.lastIndexOf('/') + 1, -3) }));
  const decisions = decisionsOf(docs, notes);
  const links = reasonsOf(files, sha);
  const original = units(docs, decisions);
  const held = new Map<Unit, string>();
  const issues: Conflict[] = [];
  const exclusions = new Map<string, Map<number, string>>();
  type End = ReasonLink['from'];
  function current(end: End) {
    return original.some(u => u.doc.path === end.path && standing(u, 'current') === true &&
      u.blocks.some(b => end.line && b.line <= end.line && end.line < b.line + b.text.split('\n').length));
  }
  function hold(end: End, why: string) {
    if (!end.line || !end.lastLine) return;
    if (!exclusions.has(end.path)) exclusions.set(end.path, new Map());
    for (let n = end.line; n <= end.lastLine; n++) exclusions.get(end.path)!.set(n, why);
  }
  if (intent === 'current') {
    // A broken citation cannot silently reinstate the old rule. A personal memo never vetoes a spec.
    const candidate = (end: End) => current(end) || (!end.line && ['knowledge','decision'].includes(roleOf(end.path)));
    const claims = links.filter(l => l.relation && ['supersedes','conflicts'].includes(l.relation.kind)
      && candidate(l.from) && candidate(l.to));
    for (const link of claims) {
      const { from, to } = link;
      const competing = claims.some(other => other !== link && other.relation?.kind === 'supersedes'
        && other.to.path === to.path && other.to.line === to.line
        && (other.from.path !== from.path || other.from.line !== from.line));
      const issue = link.cycle ? '대체 순환' : link.relation?.kind === 'conflicts' ? '구절 충돌'
        : competing ? '대체 주장 중복' : from.state !== 'ok' || to.state !== 'ok' ? '원문 버전 재확인 필요' : '';
      if (!issue) { hold(to, '대체된 구절 · 이력에서 확인'); continue; }
      hold(from, issue); hold(to, issue);
      if (words.some(w => [from,to].some(e => count(e.quote,w)))) {
        issues.push({ why: issue + ' · ' + link.reason, items: [from,to].map(e => ({
          id: e.path + ':' + e.line, path:e.path, anchor:e.anchor, line:e.quote
        })) });
      }
    }
  }
  // Separate affected source lines before ranking so another rule in the section can still answer.
  const all = original.flatMap(u => {
    const blocked = exclusions.get(u.doc.path);
    if (!blocked) return [u];
    const groups = new Map<string, Block[]>();
    for (const b of u.blocks) b.text.split('\n').forEach((text,i) => {
      const line = b.line+i, key = blocked.get(line) ?? '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push({...b,text,line});
    });
    return [...groups].map(([why,blocks]) => {
      const unit = {...u, blocks, text:blocks.map(b => plain(b.text)).join('\n')};
      if (why) held.set(unit,why);
      return unit;
    });
  });
  // Units that could answer this intent. Word rarity is counted among them, so a growing pile of tasks and sessions
  // cannot reorder current rules, and a word found only outside them (say, in a test record) cannot answer either.
  const pool = all.filter(u => !held.has(u) && standing(u, intent) === true);
  const missing = words.filter(w => !pool.some(u => count(u.text, w) > 0 || count(u.section, w) > 0));
  const df = new Map(words.map(w => [w, Math.max(1, pool.filter(u => count(u.text, w) > 0).length)]));
  const rarity = (w: string) => Math.log(1 + pool.length / df.get(w)!);
  const quote = (u: Unit) => quoteOf(u, words, rarity, intent === 'current');
  const need = Math.max(1, Math.ceil(words.length / 2));
  // Asking for the 근거 of something in history: the answer sits in a decision's 근거 line, so decisions go first.
  const forBasis = intent !== 'current' && words.includes('근거');
  const scored = words.length ? all.map(u => {
    const matched = words.filter(w => count(u.text, w) > 0);
    const score = matched.reduce((s, w) => { const tf = count(u.text, w); return s + rarity(w) * (tf * 2.2) / (tf + 1.2) * (count(u.section, w) ? 1.5 : 1); }, 0) * (forBasis && u.decision ? 2 : 1);
    return { u, matched, score };
  }).filter(s => s.matched.length >= need).sort((a, b) => b.score - a.score || a.u.doc.path.localeCompare(b.u.doc.path)) : [];
  const why = new Map(scored.map(s => [s, held.get(s.u) ?? standing(s.u, intent)]));
  let eligible = scored.filter(s => why.get(s) === true);
  // Asking what first made something (만든, 도입, 처음): later decisions that only mention it outscore the one that
  // introduced it, so decisions named after the subject come first, earliest number first (B10: DEC-0008, not DEC-0010).
  if (/만든|만들|도입|처음|최초|생긴/.test(question)) {
    const subject = words.filter(w => !/만든|만들|도입|처음|최초|생긴/.test(w) && !['근거', '작업', '결정'].includes(w));
    const named = (s: (typeof scored)[number]) => !!s.u.decision && subject.some(w => count(s.u.decision!.title, w) > 0);
    const num = (s: (typeof scored)[number]) => Number(/\d{4}$/.exec(s.u.decision!.id)?.[0] ?? 9999);
    eligible = [...eligible.filter(named).sort((a, b) => num(a) - num(b)), ...eligible.filter(s => !named(s))];
  }
  const decided = eligible.map(s => s.u.decision).filter((d): d is Decision => !!d);
  // A partly replaced decision is background when the decision that replaced it answers at least as fully: it holds
  // every question word the old one held (Codex Q2). Otherwise the old one answers a part that still holds.
  if (intent === 'current') eligible = eligible.filter(s => {
    const d = s.u.decision;
    const replaced = d?.state === '일부 대체됨' && eligible.some(r => !!r.u.decision?.replaces.includes(d.key) && s.matched.every(w => r.matched.includes(w)));
    if (replaced) why.set(s, '대체한 결정이 같은 질문에 답함(변경 배경으로)');
    // The line that would be quoted still names what was replaced (packages/tc/tsconfig.json under a packages/tc that
    // moved): following it would run a withdrawn instruction, whatever else in the decision still holds.
    const old = d?.replacedScope.filter(t => count(plain(quote(s.u).quote), t) > 0) ?? [];
    if (!replaced && old.length) why.set(s, `인용할 줄이 대체된 범위(${old.join(', ')})를 담음(현행 아님)`);
    return !replaced && !old.length;
  });
  // A question asking who, when, how long or how many is answered only by one line that holds the asked-for kind of
  // answer and every question word (or has it in its section title): a number elsewhere in the section is not it (Codex Q5-3).
  const answers = (s: (typeof scored)[number]) => {
    if (!asks) return true;
    const line = plain(quote(s.u).quote);
    return (!ANSWER[asks] || ANSWER[asks].test(line)) && words.every(w => count(line, w) > 0 || count(s.u.section, w) > 0);
  };
  eligible = eligible.filter(s => { const ok = answers(s); if (!ok) why.set(s, `물은 답의 종류(${asks})가 인용 줄에 없음`); return ok; });
  // A missing identifier (Latin letters, digits, paths) or concept (암호화) cannot be answered by other words; a missing
  // closing verb is only reported, since the rule may say it differently (불러오다 vs import).
  const verbs = new Set(parse(question).filter(t => t.verb).map(t => t.word));
  const blocking = missing.filter(w => !verbs.has(w));
  if (blocking.length) { for (const s of eligible) why.set(s, `질문의 '${blocking.join("', '")}'이(가) 근거가 될 문서에 없음`); eligible = []; }
  // Structural conflicts over every candidate decision and their replacement paths, before any limit (Codex Q4).
  const conflicts = [...conflictsOf(docs, decisions, decided), ...issues];
  const chosen = eligible.slice(0, limit);
  const evidence: Evidence[] = chosen.map(({ u, matched }) => {
    const citation = quote(u);
    const line = plain(citation.quote);
    const absent = words.filter(w => !verbs.has(w) && !count(line, w));
    return {
      source: sourceOf(u.doc.path), id: u.decision?.id, role: u.role, path: u.doc.path, section: u.section, anchor: u.anchor,
      state: u.decision?.state || undefined, status: u.decision?.status || undefined, keep: u.decision?.keepLine || undefined,
      ...citation, contentHash: u.hash, matched, absent,
      sectionOnly: absent.filter(w => matched.includes(w) || count(u.section, w) > 0),
    };
  });
  const history: HistoryItem[] = [];
  const diagnostics: string[] = [];
  const add = (item: HistoryItem) => { if (!history.some(h => h.kind === item.kind && h.id === item.id && h.of === item.of)) history.push(item); };
  for (const { u } of chosen) {
    const d = u.decision;
    if (d) {
      for (const n of d.basisMissing) diagnostics.push(`${d.id}의 근거 ${n} 작업 문서가 없음`);
      for (const other of decisions.values()) if (other.replaces.includes(d.key)) add({ kind: 'replaced-by', id: other.id, title: other.title, path: other.path, anchor: other.anchor, of: d.id, line: `대체 대상: ${other.replacesLine}` });
      for (const k of d.replaces) {
        const t = decisions.get(k);
        if (t) add({ kind: 'replaces', id: t.id, title: t.title, path: t.path, anchor: t.anchor, of: d.id, line: t.status ? `상태: ${t.status}` : `대체 대상: ${d.replacesLine}` });
        else diagnostics.push(`${d.id}의 대체 대상 ${k.replace(/^.*#/, '#')}을(를) 찾지 못함`);
      }
      for (const p of d.basis) add({ kind: 'basis', id: /REQ-\d{4}/.exec(p)![0], title: docs.find(x => x.path === p)?.title ?? p, path: p, anchor: '', of: d.id, line: '근거' });
    } else {
      // Numbers written in the quoted passage of a spec section: its background, not more evidence.
      const quoted = quote(u).line;
      const block = u.blocks.find(b => quoted >= b.line && quoted < b.line + b.text.split('\n').length) ?? u.blocks[0]!;
      for (const i of findIds(withoutCode(block.text))) {
        const target = resolveId(u.doc.path, i.prefix, i.kind, i.number, notes);
        if (!target) continue;
        const dec = i.kind === 'DEC' ? [...decisions.values()].find(x => x.path === target.path && x.id.endsWith(`DEC-${i.number}`)) : undefined;
        // The decisions file exists but holds no such number: a link with no target, not one to the whole file.
        if (i.kind === 'DEC' && !dec) { diagnostics.push(`${u.doc.path}의 ${u.section}이(가) 적은 DEC-${i.number}이(가) 결정 파일에 없음`); continue; }
        add({ kind: 'cited', id: `${i.prefix ? i.prefix + ':' : ''}${i.kind}-${i.number}`, title: dec?.title ?? docs.find(x => x.path === target.path)?.title ?? target.path, path: target.path, anchor: dec?.anchor ?? '', of: u.section, line: '이 절이 적은 번호' });
      }
    }
  }
  // A replaced decision found by its old wording: show the written path to what holds now (A → B → C), never answer from it.
  for (const s of scored.slice(0, 6)) {
    const d = s.u.decision;
    if (!d || chosen.includes(s) || d.state !== '대체됨') continue;
    const path = [d];
    for (let next = d; ;) { next = [...decisions.values()].find(o => o.replaces.includes(next.key) && !path.includes(o))!; if (!next) break; path.push(next); }
    if (path.length > 1) diagnostics.push(`${d.id}은(는) ${d.state}: ${path.map(x => `${x.id}(${x.state || '상태 줄 없음'})`).join(' → ')}`);
  }
  const related: Related[] = scored.filter(s => !chosen.includes(s)).slice(0, 6).map(s => {
    const w = why.get(s)!;
    return { role: s.u.role, path: s.u.doc.path, section: s.u.section, anchor: s.u.anchor, why: w === true ? '근거 상한 밖의 다음 후보' : w, quote: quote(s.u).quote, matched: s.matched };
  });
  // Passages I joined with a reason that holds the question's words, though the passage itself may hold none of them.
  // They lead the related list and stay out of the evidence: a reason says why I remembered it, not that it holds now.
  const joined: Related[] = [];
  for (const l of words.length ? links : []) {
    const matched = words.filter(w => count(l.reason, w) > 0 || (l.relation && [l.from,l.to].some(e => count(e.quote,w) > 0)));
    if (matched.length < need) continue;
    for (const end of [l.from, l.to]) {
      const doc = docs.find(d => d.path === end.path);
      if (!doc || [...joined, ...evidence].some(x => x.path === end.path && x.anchor === end.anchor && plain(x.quote) === plain(end.quote))) continue;
      joined.push({ role: roleOf(doc.path, doc.text), path: end.path, section: doc.blocks.find(b => b.kind === 'heading' && b.anchor === end.anchor)?.trail.at(-1) ?? doc.title, anchor: end.anchor,
        why: relationLabel(l, end === l.from) + (l.relation ? ' · 사용자 확인' : ' · 출처 미상') + ` · 연결 이유: ${l.reason}${end.state !== 'ok' ? ' (원문 재확인 필요)' : ''}`, quote: end.quote, matched });
    }
  }
  const rest = related.filter(r => !joined.some(j => j.path === r.path && j.anchor === r.anchor && plain(j.quote) === plain(r.quote)));
  return {
    question, intent, terms: words, asks, missing, result: conflicts.length ? 'conflict' : evidence.length ? 'supported' : 'insufficient_evidence', statement: null,
    reviewRequired: conflicts.length > 0 || !evidence.length || evidence.some(e => e.absent.length > 0),
    evidence, history, related: [...joined.slice(0, 6), ...rest], conflicts, diagnostics, truncated: eligible.length > chosen.length, basis: options.basis ?? { head: null, uncommitted: [] },
  };
}

/** One note, or one section of it by anchor, as written, with its hash and role. */
export function documentOf(file: File, anchor?: string): DocumentResult {
  const all = blocks(file.text);
  const base = { path: file.path, role: roleOf(file.path, file.text), contentHash: sha(file.text), headings: all.filter(b => b.kind === 'heading').map(b => ({ level: b.level, text: plain(b.text), anchor: b.trail.length ? b.anchor : '' })) };
  if (!anchor) return { ...base, section: null, anchor: null, text: file.text };
  // The exact anchor first (책임-1 is the second 책임); a prefix (dec-0003 for dec-0003-용광로-…) only when it names one heading.
  const prefixed = all.filter(b => b.kind === 'heading' && b.anchor.startsWith(anchor + '-'));
  const head = all.find(b => b.kind === 'heading' && b.anchor === anchor) ?? (prefixed.length === 1 ? prefixed[0] : undefined);
  if (!head) return { ...base, section: null, anchor, text: '' };
  const end = all.find(b => b.index > head.index && b.kind === 'heading' && b.level <= head.level)?.line;
  const lines = file.text.split(/\r?\n/);
  return { ...base, section: plain(head.text), anchor: head.anchor, text: lines.slice(head.line - 1, end ? end - 1 : undefined).join('\n').trimEnd() };
}
