import { blocks, findIds, headings, isDecisionsFile, kindOf, plain, projectRoot, resolveId, withoutCode, type Block } from '@control-tower/shared/safe-room/links.ts';

export { plain };
import type { Change, ConnectResult, DecisionRef, Involved, PassageMatch, RelatedTask } from '@control-tower/shared/safe-room/passages.ts';

/**
 * A decision section runs from its heading (section) up to the next heading of level 1 or 2 (end). keepLine and
 * replacedLine are the optional `- 유지:` / `- 대체:` lines a partly replaced decision may carry (REQ-0015 convention).
 * replacedScope: paths and code names that were replaced (from its own 상태/대체 lines and from the 대체 대상 line of the
 * decision that replaced it), so a line still naming them is not a current instruction. basisMissing: 근거 numbers
 * with no task note. A number defined twice keeps both sections; the second one's key gets @line.
 */
export type Decision = DecisionRef & { replaces: string[]; replacesLine: string; basis: string[]; basisMissing: string[]; section: number; end: number; keepLine: string; replacedLine: string; replacedScope: string[]; selfReplacing: boolean };
export type Doc = { path: string; text: string; blocks: Block[]; title: string };

const MAX_MATCHES = 30;

const ASCII_WORD = /[A-Za-z0-9_]/;
const JOINED = /[A-Za-z0-9_-]/;

/** Positions of `query` in `text` that are not part of a longer identifier (packages/tc is not packages/tc-old). */
export function occurrences(text: string, query: string): number[] {
  const out: number[] = [];
  if (!query) return out;
  for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + 1)) {
    const before = text[at - 1], after = text[at + query.length];
    if (ASCII_WORD.test(query[0]!) && before !== undefined && JOINED.test(before)) continue;
    if (ASCII_WORD.test(query.at(-1)!) && after !== undefined && JOINED.test(after)) continue;
    out.push(at);
  }
  return out;
}

const keyOf = (root: string, number: string) => `${root}DEC-${number}`;
const idOf = (root: string, number: string) => (root ? `${root.slice('docs/legacy/'.length, -1)}:` : '') + `DEC-${number}`;
// `## DEC-0001: title`, or `## DEC-0001 — title` as the melted-in originals write it.
const DEC_HEAD = /^##\s+DEC-(\d{4})(?::|\s+[—–-]\s)\s*(.*)$/;
/** Paths and code names in a raw Markdown line (link targets left out): the part of a decision a replacement names. */
const scopeOf = (raw: string) => [...new Set([...raw.replace(/\]\([^)]*\)/g, ']').matchAll(/`([^`\n]+)`|[A-Za-z0-9_./-]+/g)].filter(m => m[1] !== undefined || m[0].includes('/')).map(m => (m[1] ?? m[0]).replace(/^\/+|\/+$/g, '').trim()).filter(t => /[A-Za-z0-9]/.test(t)))];
const stateOf = (status: string) => status.split(/\s[—–-]\s|[.(:]/)[0]!.trim();
const ref = (d: Decision): DecisionRef => ({ key: d.key, id: d.id, title: d.title, path: d.path, anchor: d.anchor, status: d.status, state: d.state, form: d.form });

/**
 * Decision sections of every decisions file: `## DEC-NNNN: title`, and older `## YYYY-MM-DD: title` sections kept as
 * dated decisions (state 미분류 unless they say 일부 대체됨). 상태, 대체 대상 and 근거 lines are read in the file's own
 * source; a 대체 대상 line may point at a dated decision by its #anchor link.
 */
export function decisionsOf(docs: Doc[], notes: ReadonlySet<string>): Map<string, Decision> {
  const out = new Map<string, Decision>();
  const replacedBy: { root: string; raw: string; by: string }[] = [];
  for (const doc of docs) {
    if (!isDecisionsFile(doc.path)) continue;
    const root = projectRoot(doc.path);
    let current: Decision | null = null;
    for (const b of doc.blocks) {
      if (b.kind === 'heading' && b.level <= 2) {
        if (current) current.end = b.index;
        const head = b.text.trim();
        const dec = b.level === 2 ? DEC_HEAD.exec(head) : null;
        const dated = b.level === 2 && !dec ? /^##\s+(\d{4}-\d{2}-\d{2}):\s*(.*)$/.exec(head) : null;
        const base = { path: doc.path, anchor: b.anchor, status: '', replaces: [], replacesLine: '', basis: [], basisMissing: [], section: b.index, end: Infinity, keepLine: '', replacedLine: '', replacedScope: [], selfReplacing: false };
        current = dec ? { ...base, key: keyOf(root, dec[1]!), id: idOf(root, dec[1]!), title: dec[2]!.trim(), state: '', form: 'dec' }
          : dated ? { ...base, key: `${root}#${b.anchor}`, id: dated[1]!, title: dated[2]!.trim(), state: '미분류', form: 'dated' } : null;
        if (current && out.has(current.key)) current.key += `@${b.line}`;
        if (current) out.set(current.key, current);
        continue;
      }
      if (!current || b.kind !== 'item') continue;
      const line = plain(b.text);
      const ids = findIds(withoutCode(b.text));
      if (line.startsWith('상태:')) {
        current.status = line.slice(3).trim(); current.state = stateOf(current.status);
        // The sentences of the 상태 line that say what was replaced ("배치(`packages/tc`)는 DEC-0003으로 대체.").
        for (const part of b.text.split(/[.。]\s/)) if (part.includes('대체') && !/유효\s*$/.test(part.trim())) current.replacedScope.push(...scopeOf(part));
      }
      else if (current.form === 'dated' && line.startsWith('일부 대체됨:')) { current.status = line; current.state = '일부 대체됨'; }
      else if (line.startsWith('유지:')) current.keepLine = line.slice(3).trim();
      else if (line.startsWith('대체:')) { current.replacedLine = line.slice(3).trim(); current.replacedScope.push(...scopeOf(b.text)); }
      else if (line.startsWith('대체 대상:')) {
        current.replacesLine = line.slice('대체 대상:'.length).trim();
        // "없음. DEC-0001의 기능 범위는 유지한다." names a decision only to explain: it replaces nothing.
        if (/^없음/.test(current.replacesLine)) continue;
        replacedBy.push({ root, raw: b.text, by: current.key });
        const byNumber = ids.filter(i => i.kind === 'DEC').map(i => keyOf(i.prefix ? `docs/legacy/${i.prefix}/` : root, i.number));
        const byAnchor = [...b.text.matchAll(/\]\(#([^)\s]+)\)/g)].map(m => `${root}#${m[1]}`);
        current.replaces = [...new Set([...byNumber, ...byAnchor])];
      } else if (line.startsWith('근거:')) {
        for (const i of ids.filter(i => i.kind === 'REQ')) {
          const path = resolveId(doc.path, i.prefix, i.kind, i.number, notes)?.path;
          if (path) current.basis.push(path); else current.basisMissing.push(`${i.prefix ? i.prefix + ':' : ''}REQ-${i.number}`);
        }
      }
    }
  }
  // A #anchor link in a 대체 대상 line may name a DEC by its heading anchor: resolve it to that DEC's key.
  const byAnchor = new Map([...out.values()].map(d => [`${projectRoot(d.path)}#${d.anchor}`, d.key]));
  for (const d of out.values()) {
    d.replaces = [...new Set(d.replaces.map(k => byAnchor.get(k) ?? k))];
    // Kept, not dropped: a decision replacing itself is a cycle of one, reported as a conflict.
    d.selfReplacing = d.replaces.includes(d.key);
  }
  // What the replacing decision says it took over: the paths written in the comma part that names the old decision.
  for (const { root, raw, by } of replacedBy) for (const part of raw.split(/[,，]\s*/)) {
    const named = [...findIds(withoutCode(part)).filter(i => i.kind === 'DEC').map(i => keyOf(i.prefix ? `docs/legacy/${i.prefix}/` : root, i.number)),
      ...[...part.matchAll(/\]\(#([^)\s]+)\)/g)].map(m => byAnchor.get(`${root}#${m[1]}`) ?? '')];
    for (const key of new Set(named)) { const d = out.get(key); if (d && key !== by) d.replacedScope.push(...scopeOf(part)); }
  }
  for (const d of out.values()) d.replacedScope = [...new Set(d.replacedScope)];
  return out;
}

/** The decision keys a passage names, resolved in the note's own source; numbers without a decision are dropped. */
function cited(path: string, text: string, decisions: ReadonlyMap<string, Decision>): string[] {
  const root = projectRoot(path);
  return findIds(withoutCode(text)).filter(i => i.kind === 'DEC').map(i => keyOf(i.prefix ? `docs/legacy/${i.prefix}/` : root, i.number)).filter(k => decisions.has(k));
}

/** Listing order: passages inside a decision, then specs and other notes, originals, tasks, and last sessions and handoffs. */
function orderOf(path: string, inDecision: boolean): number {
  if (inDecision) return 0;
  if (/\/sessions\/|docs\/ai\/handoff\.md$/.test(path)) return 4;
  if (/\/tasks\//.test(path)) return 3;
  return path.startsWith('docs/legacy/') ? 2 : 1;
}

const taskOf = (path: string) => /^(.*docs\/ai\/tasks\/REQ-\d{4})\//.exec(path)?.[1];

function excerpt(text: string, at: number, length: number): { excerpt: string; at: number } {
  const start = Math.max(0, at - 60), end = Math.min(text.length, at + length + 100);
  const head = start > 0 ? '…' : '';
  return { excerpt: head + text.slice(start, end) + (end < text.length ? '…' : ''), at: at - start + head.length };
}

/**
 * What a phrase selected in `from` connects to: passages with the same wording; as evidence, the decisions whose own
 * section holds the wording, what replaced them (or what they replaced) and the tasks named as their 근거; and, kept
 * apart as candidates, decisions only written next to the wording. Co-occurrence finds things but proves nothing, so
 * candidates are never followed. Every link shown is written in a note.
 */
export function connect(query: string, from: string, files: { path: string; text: string }[]): ConnectResult {
  const q = query.normalize('NFC').replace(/\s+/g, ' ').trim();
  const notes = new Set(files.map(f => f.path));
  const docs: Doc[] = files.map(f => ({ ...f, blocks: blocks(f.text), title: headings(f.text).find(h => h.level === 1)?.text ?? f.path.slice(f.path.lastIndexOf('/') + 1, -3) }));
  const titleOf = new Map(docs.map(d => [d.path, d.title]));
  const decisions = decisionsOf(docs, notes);
  const involved = new Map<string, Involved>();
  // The strongest reason wins: the passage sits in the decision, then names it, then rests on its task.
  const rank = { section: 0, cited: 1, basis: 2 } as const;
  const by = new Map<string, Set<string>>();
  const involve = (key: string, why: Involved['why'], note: string) => {
    const d = decisions.get(key), old = involved.get(key);
    if (!d) return;
    by.set(key, (by.get(key) ?? new Set()).add(note));
    if (!old || rank[why] < rank[old.why]) involved.set(key, { ...ref(d), why, notes: 0 });
  };
  const found: (PassageMatch & { order: number })[] = [];
  let inSource = 0;
  if (q.length >= 2) for (const doc of docs) {
    let hit = false;
    for (const b of doc.blocks) {
      const text = plain(b.text);
      // Letter case is not part of the wording: safe-room and Safe-room are the same phrase (REQ-0031).
      const at = occurrences(text.toLowerCase(), q.toLowerCase())[0];
      if (at === undefined) continue;
      hit = true;
      // The decision whose section holds the passage: the DEC heading itself or any block under it.
      const holder = [...decisions.values()].find(d => d.path === doc.path && d.section <= b.index && b.index < d.end);
      if (holder) involve(holder.key, 'section', doc.path);
      for (const key of cited(doc.path, b.text, decisions)) involve(key, 'cited', doc.path);
      // In the note the phrase came from, the whole section around it is the context.
      if (doc.path === from) for (const other of doc.blocks) if (other.section === b.section && other.index !== b.index) for (const key of cited(doc.path, other.text, decisions)) involve(key, 'cited', doc.path);
      // The note the phrase came from is the reader's own context, not a finding: count it, list the others.
      if (doc.path === from) { inSource++; continue; }
      const e = excerpt(text, at, q.length);
      found.push({ path: doc.path, title: doc.title, kind: kindOf(doc.path), anchor: b.anchor, trail: b.trail, excerpt: e.excerpt, at: e.at, length: q.length, decision: holder && ref(holder), order: orderOf(doc.path, !!holder) });
    }
    const task = hit ? taskOf(doc.path) : undefined;
    if (task) for (const d of decisions.values()) if (d.basis.includes(task + '/README.md')) involve(d.key, 'basis', doc.path);
  }
  // Rank every passage first, then cut: a rule in docs/structure.md must not lose its place to the 30 task notes before it.
  found.sort((a, b) => a.order - b.order || a.path.localeCompare(b.path));
  const matches: PassageMatch[] = found.slice(0, MAX_MATCHES).map(({ order: _, ...m }) => m);
  for (const [key, d] of involved) d.notes = by.get(key)!.size;
  const evidence = [...involved.values()].filter(d => d.why === 'section');
  const candidates = [...involved.values()].filter(d => d.why !== 'section').sort((a, b) => b.notes - a.notes || a.id.localeCompare(b.id));
  // From the evidence only (never from candidates): the whole written replacement path both ways, A → B → C, each
  // decision visited once, so a renamed rule still leads to the one that holds now; and the 근거 tasks.
  const changes: Change[] = [];
  const seen = new Set<string>();
  const change = (by: Decision, target: Decision) => { const k = by.key + '>' + target.key; if (!seen.has(k)) { seen.add(k); changes.push({ by: ref(by), replaces: ref(target), line: by.replacesLine }); } };
  const visited = new Set<string>();
  const queue = evidence.map(d => d.key);
  while (queue.length) {
    const key = queue.shift()!;
    if (visited.has(key)) continue;
    visited.add(key);
    const d = decisions.get(key)!;
    for (const other of decisions.values()) if (other.replaces.includes(key)) { change(other, d); queue.push(other.key); }
    for (const target of d.replaces) { const t = decisions.get(target); if (t) { change(d, t); queue.push(t.key); } }
  }
  const tasks: RelatedTask[] = [];
  const taskSeen = new Set<string>();
  for (const d of [...evidence.map(e => decisions.get(e.key)!), ...changes.map(c => decisions.get(c.by.key)!)]) {
    for (const path of d.basis) if (!taskSeen.has(path)) {
      taskSeen.add(path);
      tasks.push({ path, title: titleOf.get(path) ?? path, id: /REQ-\d{4}/.exec(path)![0], via: ref(d) });
    }
  }
  return { query: q, from, total: found.length, inSource, matches, decisions: evidence, candidates, changes, tasks };
}
