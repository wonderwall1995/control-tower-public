// Link rules shared by the server (backlink index) and the web (rendering). Paths are vault paths: repo-relative, '/' separated.

export type NoteKind = 'ct' | 'tc' | 'memo';
export type Target = { path: string; anchor?: string };
export type Heading = { level: number; text: string; slug: string };

export const MEMO_DIR = 'data/safe-room/';
/** The one note that keeps link reasons (reasons.ts). */
export const LINKS_NOTE = MEMO_DIR + '연결.md';

export function kindOf(path: string): NoteKind {
  if (path.startsWith(MEMO_DIR)) return 'memo';
  if (path.startsWith('docs/legacy/tc-to-json/') || path.startsWith('data/tc/') || /^packages\/[^/]+\/(src\/)?tc\//.test(path)) return 'tc';
  return 'ct';
}

const insideRepo = (path: string) => !path.split('/').some(p => p === '' || p === '..' || p.startsWith('.') || p === 'node_modules' || p === 'dist') && !path.includes('\\');

/** Vault membership: Markdown outside dot folders, node_modules and dist. */
export const inVault = (path: string): boolean => path.endsWith('.md') && insideRepo(path);

/** Other files under docs/ and data/ (REQ-0050): shown and opened read-only, never searched, linked or written. */
export const isDataFile = (path: string): boolean => /^(docs|data)\//.test(path) && !path.endsWith('.md') && insideRepo(path);

export type FileType = 'md' | 'json' | 'yaml' | 'other';
export const fileType = (path: string): FileType => path.endsWith('.md') ? 'md' : path.endsWith('.json') ? 'json' : /\.ya?ml$/.test(path) ? 'yaml' : 'other';

export const noteName = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');

/** GitHub-style heading anchor, which the existing docs already link to. */
export const slug = (text: string) => text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

/** Read by the same splitter as lookups, so code fences and repeated headings (책임, 책임-1) mean the same everywhere. */
export function headings(text: string): Heading[] {
  return blocks(text).filter(b => b.kind === 'heading').map(b => ({ level: b.level, text: b.trail.at(-1)!, slug: b.anchor }));
}

function normalize(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.join('/');
}

/** A Markdown link href written in `from`; null when it is external or not a vault note. */
export function resolveHref(from: string, href: string, notes: ReadonlySet<string>): Target | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;
  const [rawPath = '', rawAnchor] = href.split('#', 2);
  let decoded: string;
  try { decoded = decodeURIComponent(rawPath); } catch { return null; }
  const anchor = rawAnchor ? safeDecode(rawAnchor) : undefined;
  if (decoded === '') return anchor ? { path: from, anchor } : null;
  const base = decoded.startsWith('/') ? '' : from.slice(0, from.lastIndexOf('/') + 1);
  let path = normalize(base + decoded);
  if (path === null) return null;
  if (!path.endsWith('.md')) path = notes.has(path + '/README.md') ? path + '/README.md' : path;
  return notes.has(path) ? { path, anchor } : null;
}

function safeDecode(text: string) { try { return decodeURIComponent(text); } catch { return text; } }

/** [[name]], [[folder/name]] or [[name#heading]]: exact vault path first, then the closest note with that file name. */
export function resolveWiki(from: string, target: string, notes: ReadonlySet<string>): Target | null {
  const [name = '', heading] = target.split('#', 2);
  const anchor = heading ? slug(heading) : undefined;
  if (name.trim() === '') return heading ? { path: from, anchor } : null;
  const wanted = name.trim().replace(/\.md$/, '');
  if (notes.has(wanted + '.md')) return { path: wanted + '.md', anchor };
  const matches = [...notes].filter(p => p.endsWith('/' + wanted + '.md') || p === wanted + '.md' || (!wanted.includes('/') && noteName(p) === wanted));
  if (!matches.length) return null;
  // Prefer the note nearest to the source folder, then the shortest path.
  const dir = from.slice(0, from.lastIndexOf('/') + 1);
  matches.sort((a, b) => Number(b.startsWith(dir)) - Number(a.startsWith(dir)) || a.length - b.length || a.localeCompare(b));
  return { path: matches[0]!, anchor };
}

export type IdMatch = { index: number; length: number; prefix?: string; kind: string; number: string };

/**
 * REQ-0009, DEC-0004 or an origin-prefixed tc-to-json:REQ-0010 in plain text. The prefix is looked up behind the number
 * instead of in one regex, so every pattern stays a single level of repetition.
 */
export function findIds(text: string): IdMatch[] {
  const out: IdMatch[] = [];
  for (const m of text.matchAll(/(REQ|DEC)-(\d{4})(?![\w-])/g)) {
    const before = text.slice(Math.max(0, m.index - 41), m.index);
    const prefix = /(?:^|[^\w/-])([a-z0-9][a-z0-9-]*):$/.exec(before);
    if (!prefix && /[\w/-]$/.test(before)) continue;
    // A name that starts at the window edge may be cut off: not a prefix we can trust.
    if (prefix && m.index > 41 && prefix.index === 0 && /[a-z0-9]/.test(prefix[0][0]!)) continue;
    const start = prefix ? m.index - prefix[1]!.length - 1 : m.index;
    out.push({ index: start, length: m.index + m[0].length - start, prefix: prefix?.[1], kind: m[1]!, number: m[2]! });
  }
  return out;
}

/** Root of the project a note belongs to: '' for control-tower, 'docs/legacy/<name>/' for a melted-in original. */
export function projectRoot(path: string): string {
  const m = /^docs\/legacy\/([^/]+)\//.exec(path);
  return m ? m[0] : '';
}

/**
 * REQ-0009 / DEC-0004 / tc-to-json:REQ-0010. Unprefixed numbers belong to the project the note was written in
 * (a legacy note's REQ-0010 is that original's), prefixed ones to docs/legacy/<prefix>/.
 */
export function resolveId(from: string, prefix: string | undefined, kind: string, number: string, notes: ReadonlySet<string>): Target | null {
  const root = prefix ? `docs/legacy/${prefix}/` : projectRoot(from);
  if (kind === 'REQ') {
    const path = `${root}docs/ai/tasks/REQ-${number}/README.md`;
    if (!notes.has(path)) return null;
    // A session cannot cite a task that did not exist yet: a number written before the task's first session meant
    // something else (another repository's REQ), so a task created later must not take the old mention over.
    const written = sessionTime(from);
    const first = written && [...notes].filter(n => n.startsWith(`${root}docs/ai/tasks/REQ-${number}/sessions/`)).map(sessionTime).filter(Boolean).sort()[0];
    return first && written < first ? null : { path };
  }
  const path = `${root}docs/ai/decisions.md`;
  return notes.has(path) ? { path, anchor: `dec-${number}` } : null;
}

/** The UTC time a session note was opened, from its file name (2026-12-18_120040_UTC_…), or '' for any other note. */
export const sessionTime = (path: string) => /\/sessions\/(\d{4}-\d{2}-\d{2}_\d{6})_[^/]*\.md$/.exec(path)?.[1] ?? '';

/** The decisions file of a project: docs/ai/decisions.md at its root, not one that happens to sit deeper (packages/tc/docs/ai/…). */
export const isDecisionsFile = (path: string) => path === projectRoot(path) + 'docs/ai/decisions.md';

/** Text with fenced and inline code blanked out, so links and tags inside code are ignored. */
export function withoutCode(text: string): string {
  return text.replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)/g, m => m.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, m => ' '.repeat(m.length));
}

/** [[target]] or [[target|alias]]; the alias is split off in code. */
export const WIKI = /\[\[([^\]\n]+)\]\]/g;
export function wikiParts(inner: string): { target: string; label: string } {
  const bar = inner.indexOf('|');
  return bar < 0 ? { target: inner, label: inner } : { target: inner.slice(0, bar), label: inner.slice(bar + 1) || inner.slice(0, bar) };
}

export const TAG = /(?<=^|\s)#([\p{L}_][\p{L}\p{N}_/-]*|\d+[\p{L}_][\p{L}\p{N}_/-]*)/gu;

export function withoutComments(text: string) {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, m => m.replace(/[^\n]/g, ' '));
}

export function tagOccurrences(text: string) {
  const result: { tag: string; line: number; column: number }[] = [];
  const visible = withoutComments(withoutCode(text));
  visible.split('\n').forEach((line, index) => {
    if (/^\s*#{1,6}\s/.test(line)) return;
    for (const m of line.matchAll(TAG)) {
      if (!/^[0-9a-f]{3,8}$/i.test(m[1]!)) result.push({ tag: m[1]!, line: index + 1, column: m.index + 1 });
    }
  });
  return result;
}

export function tagsOf(text: string): string[] {
  return [...new Set(tagOccurrences(text).map(item => item.tag))].sort();
}

/** Every note `from` links to, by Markdown link, wikilink or REQ/DEC number. */
export function outgoing(from: string, text: string, notes: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  const body = withoutCode(text);
  for (const m of body.matchAll(WIKI)) { const t = resolveWiki(from, wikiParts(m[1]!).target, notes); if (t) out.add(t.path); }
  for (const m of body.matchAll(/\]\(\s*<?([^)\s>]+)/g)) { const t = resolveHref(from, m[1]!, notes); if (t) out.add(t.path); }
  for (const m of findIds(body)) { const t = resolveId(from, m.prefix, m.kind, m.number, notes); if (t) out.add(t.path); }
  out.delete(from);
  return [...out].sort();
}

export type BlockKind = 'heading' | 'para' | 'item' | 'row' | 'code';
/** A located piece of a note: `section` is the index of the heading block it sits under (-1 before any heading). */
export type Block = { index: number; kind: BlockKind; text: string; line: number; level: number; section: number; trail: string[]; anchor: string };

/**
 * Splits Markdown into headings, paragraphs, list items (with their continuation lines), table rows and code fences,
 * each with its heading trail and section anchor, so a reference keeps where it was written.
 */
export function blocks(text: string): Block[] {
  const out: Block[] = [];
  const trail: { level: number; text: string; index: number; anchor: string }[] = [];
  // A repeated heading gets -1, -2… like GitHub and the screen (markdown.ts), so each one can be opened by its anchor.
  const used = new Map<string, number>();
  let current: Block | null = null;
  let fence: string | null = null;
  const where = () => { const h = trail.at(-1); return { section: h?.index ?? -1, trail: trail.map(t => t.text), anchor: h?.anchor ?? '' }; };
  const flush = () => { if (current) { out.push(current); current = null; } };
  const start = (kind: BlockKind, line: number, value: string) => { flush(); current = { index: out.length, kind, text: value, line: line + 1, level: 0, ...where() }; };
  text.split(/\r?\n/).forEach((line, i) => {
    if (fence !== null) {
      current!.text += '\n' + line;
      if (line.trimStart().startsWith(fence)) { fence = null; flush(); }
      return;
    }
    const open = /^\s*(```|~~~)/.exec(line);
    if (open) { start('code', i, line); fence = open[1]!; return; }
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = h[1]!.length;
      while (trail.length && trail.at(-1)!.level >= level) trail.pop();
      const base = slug(h[2]!), n = used.get(base) ?? 0;
      used.set(base, n + 1);
      trail.push({ level, text: h[2]!, index: out.length, anchor: n ? `${base}-${n}` : base });
      out.push({ index: out.length, kind: 'heading', text: line, line: i + 1, level, ...where() });
      return;
    }
    if (line.trim() === '') { flush(); return; }
    if (/^\s*\|/.test(line)) { if (!/^\s*\|?\s*:?-{2,}/.test(line)) { start('row', i, line); flush(); } return; }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) { start('item', i, line); return; }
    const c = current as Block | null;
    if (c && (c.kind === 'para' || c.kind === 'item')) c.text += '\n' + line;
    else start('para', i, line);
  });
  flush();
  return out;
}
/** What a note is for when answering "what is the rule now" (REQ-0014, docs/safe-room-ssot.md section 2). */
export type NoteRole = 'knowledge' | 'decision' | 'task' | 'session' | 'archive' | 'proposal' | 'reference';
export const ROLE_LABEL: Record<NoteRole, string> = { knowledge: '명세', decision: '결정', task: '작업', session: '세션', archive: '원본', proposal: '제안·메모', reference: '참고' };

/**
 * A note that says, near its top, that it is a draft or a proposal is one wherever it sits: `- 상태: 초안`, also bold,
 * in a table row, or as `status: draft` in front matter. A missed mark would turn a draft into the current rule.
 */
export const isDraft = (text: string) => text.split(/\r?\n/).slice(0, 12).some(line => /^[\s\-*|]*(상태|status)\s*[:|]\s*(초안|제안|draft|proposal)(?![가-힣A-Za-z])/i.test(line.replace(/[*_`]{1,2}(?=\S)|(?<=\S)[*_`]{1,2}/g, '')));

/**
 * Notes Safe-room shows but does not change (DEC-0030): melted-in originals and past session records, which are kept as
 * they were, and any note with a `- 읽기 전용` line near its top. Agents and editors outside Safe-room are not stopped.
 */
export const isReadOnly = (path: string, text: string) => path.startsWith('docs/legacy/') || path.includes('/sessions/')
  || text.split(/\r?\n/).slice(0, 12).some(line => {
    // "- **읽기 전용**: 예" or "| 읽기 전용 | 네 |" → ["읽기전용", "예"]
    const [name, value = '예', ...more] = line.replace(/[*\s.-]/g, '').split(/[:|]/).filter(Boolean);
    return name === '읽기전용' && !more.length && ['예', '네', 'yes', 'true'].includes(value.toLowerCase());
  });

/**
 * Roles come from the path alone, so no note has to be edited: specs right under docs/ are the current rules,
 * the decisions file holds decisions, tasks, sessions and the handoff are history, melted-in originals are archive,
 * memos and drafts are proposals. Anything else is reference.
 */
export function roleOf(path: string, text = ''): NoteRole {
  if (path.startsWith('docs/legacy/')) return 'archive';
  if (path.startsWith(MEMO_DIR) || isDraft(text)) return 'proposal';
  if (path === 'docs/ai/decisions.md') return 'decision';
  if (/^docs\/ai\/tasks\/[^/]+\/README\.md$/.test(path)) return 'task';
  if (/\/sessions\//.test(path) || path === 'docs/ai/handoff.md') return 'session';
  if (/^docs\/[^/]+\.md$/.test(path)) return 'knowledge';
  return 'reference';
}

/** Search copy of Markdown: link and emphasis syntax gone, NFC, single spaces. The note itself is never changed. */
export function plain(markdown: string): string {
  return markdown
    .replace(/^\s*#{1,6}\s+/, '').replace(/^\s*([-*+]|\d+[.)])\s+/, '')
    .replace(/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, '$2').replace(/\[\[([^\]\n]+)\]\]/g, '$1')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/[`*]/g, '').replace(/\|/g, ' ')
    .normalize('NFC').replace(/\s+/g, ' ').trim();
}
