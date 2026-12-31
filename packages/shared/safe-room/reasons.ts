import { blocks, isReadOnly, LINKS_NOTE, MEMO_DIR, noteName, plain, slug, resolveHref, resolveWiki, WIKI, wikiParts, withoutCode } from './links.ts';

// Link reasons (REQ-0031, DEC-0030): why I joined two passages, kept as plain Markdown in one note so people, Git and
// other tools read the same thing. They help finding an old passage again; they never make it a current rule.
//   ## <the reason, one line>
//   - 출발: [<title>](<href>) `<quote>`
//   - 도착: [<title>](<href>) `<quote>`
//   - 적은 날: 2026-12-24

export type LinkEnd = { path: string; anchor: string; quote: string; hash?: string };
export const relationLabels = {
  related: ['관련 있음', '관련 있음'],
  verifies: ['검증함', '검증받음'],
  supersedes: ['대체함', '대체됨'],
  conflicts: ['충돌함', '충돌함']
} as const;
export type Relation = keyof typeof relationLabels;
export type RelationChoice = { kind: Relation; origin: 'manual' | 'suggested' };
export type EndState = 'ok' | 'changed' | 'missing' | 'ambiguous' | 'revised';
type SavedEnd = LinkEnd & { state: EndState; line?: number; lastLine?: number };
export type ReasonLink = {
  reason: string; anchor: string; date: string; from: SavedEnd; to: SavedEnd;
  relation?: RelationChoice & { confirmedBy: 'user' }; cycle?: boolean;
};
export function relationLabel(link: ReasonLink, reverse = false) {
  return link.relation ? relationLabels[link.relation.kind][reverse ? 1 : 0] : '관계 미지정';
}

const one = (text: string) => text.replace(/\s+/g, ' ').trim();
export const MAX_REASON = 300, MAX_QUOTE = 300;

/** A vault path as an href written in `from`. Only what would break a Markdown link is encoded: Korean stays readable. */
export function hrefTo(from: string, path: string, anchor = ''): string {
  const a = from.split('/').slice(0, -1), b = path.split('/');
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  const enc = (s: string) => s.replace(/[%\s()<>#?]/g, c => c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c));
  return '../'.repeat(a.length - same) + enc(b.slice(same).join('/')) + (anchor ? '#' + enc(anchor) : '');
}

export const LINKS_HEAD = '# 연결 이유\n\nSafe-room에서 두 구절을 이으며 적은 이유. 옛 글을 다시 찾는 데 쓰고, 현행 규칙의 근거로는 쓰지 않는다. 직접 고치거나 지워도 된다.\n';

export function reasonText(reason: string, from: LinkEnd, to: LinkEnd, date: string, choice?: RelationChoice): string {
  const end = (label: string, e: LinkEnd) => `- ${label}: [${noteName(e.path).replace(/[[\]]/g, '')}](${hrefTo(LINKS_NOTE, e.path, e.anchor)}) \`${one(e.quote).replace(/`/g, "'").slice(0, MAX_QUOTE)}\`\n`;
  const metadata = choice ? ['- 관계: v1', choice.kind, choice.origin, 'user', from.hash, to.hash].join(' ') + '\n' : '';
  return `\n## ${one(reason).replace(/^#+\s*/, '').slice(0, MAX_REASON)}\n\n${end('출발', from)}${end('도착', to)}- 적은 날: ${date}\n${metadata}`;
}

// Rendered text and Markdown differ in marks and spacing only.
const bare = (text: string) => text.split('\n').map(plain).join('').replace(/[\s`'"*_~|\\]/g, '');

/** The links written in the links note; an entry someone broke by hand is skipped, not guessed. */
export function reasonsOf(files: { path: string; text: string }[], digest?: (text: string) => string): ReasonLink[] {
  const note = files.find(f => f.path === LINKS_NOTE);
  if (!note) return [];
  const texts = new Map(files.map(f => [f.path, f.text]));
  // The end's note may be gone: read its path without asking whether it exists.
  const any = { has: (p: string) => p.endsWith('.md') } as unknown as ReadonlySet<string>;
  const sections = new Map<string, ReturnType<typeof blocks>>();
  const hashes = new Map<string, string>();
  const read = (line: string, hash?: string): SavedEnd | null => {
    const href = /\]\(([^)\s]+)\)/.exec(line);
    const target = href && resolveHref(LINKS_NOTE, href[1]!, any);
    if (!target) return null;
    const quote = line.slice(href.index + href[0].length).split('`')[1] ?? '', text = texts.get(target.path);
    const anchor = target.anchor ?? '';
    const end = { path: target.path, anchor, quote, hash };
    if (text === undefined) return { ...end, state: 'missing' };
    const parts = sections.get(target.path) ?? blocks(text);
    sections.set(target.path, parts);
    let scope = parts;
    if (anchor) {
      const start = parts.findIndex(b => b.kind === 'heading' && b.anchor === anchor);
      if (start < 0) return { ...end, state: 'changed' };
      const stop = parts.findIndex(b => b.index > start && b.kind === 'heading' && b.level <= parts[start].level);
      scope = parts.slice(start, stop < 0 ? undefined : stop);
    }
    const wanted = bare(quote);
    const lines = scope.flatMap(b => b.text.split('\n').map((v,i) => ({ n: b.line+i, value: bare(v) })));
    const body = lines.map(l => l.value).join('');
    const at = wanted ? body.indexOf(wanted) : -1;
    if (at < 0) return { ...end, state: 'changed' };
    if (body.indexOf(wanted, at+1) >= 0) return { ...end, state: 'ambiguous' };
    let pos = 0, first = 0, last = 0;
    for (const l of lines) {
      pos += l.value.length;
      if (!first && pos > at) first = l.n;
      if (pos >= at + wanted.length) { last = l.n; break; }
    }
    if (hash && digest && !hashes.has(end.path)) hashes.set(end.path, digest(text));
    const state = hash && digest && hashes.get(end.path) !== hash ? 'revised' : 'ok';
    return { ...end, state, line: first, lastLine: last };
  };
  const all = blocks(note.text), out: ReasonLink[] = [];
  for (const h of all) {
    if (h.kind !== 'heading' || h.level !== 2) continue;
    const line = (label: string) => all.find(b => b.section === h.index && b.kind === 'item' && plain(b.text).startsWith(label + ':'))?.text ?? '';
    const meta = /^관계: v1 (related|verifies|supersedes|conflicts) (manual|suggested) user ([a-f0-9]{64}) ([a-f0-9]{64})$/.exec(plain(line('관계')).trim());
    const relation = meta ? { kind: meta[1] as Relation, origin: meta[2] as RelationChoice['origin'], confirmedBy: 'user' as const } : undefined;
    const from = read(line('출발'), meta?.[3]), to = read(line('도착'), meta?.[4]);
    if (from && to) out.push({ reason: h.trail.at(-1)!, anchor: h.anchor, date: plain(line('적은 날')).slice('적은 날:'.length).trim(), from, to, relation });
  }
  // Detect cycles even after a manual merge of two otherwise valid link notes.
  const key = (e: SavedEnd) => JSON.stringify([e.path, e.line, e.lastLine]);
  const edges = out.filter(r => r.relation?.kind === 'supersedes' && r.from.state === 'ok' && r.to.state === 'ok');
  const graph = new Map<string, string[]>();
  for (const r of edges) {
    const source = key(r.from);
    if (!graph.has(source)) graph.set(source, []);
    graph.get(source)!.push(key(r.to));
  }
  for (const edge of edges) {
    const seen = new Set<string>(), stack = [key(edge.to)];
    while (stack.length) {
      const next = stack.pop()!;
      if (next === key(edge.from)) { edge.cycle = true; break; }
      if (seen.has(next)) continue;
      seen.add(next);
      for (const target of graph.get(next) ?? []) stack.push(target);
    }
  }
  return out;
}

/** `text` of the note `at` with every link to `old` pointing at `next`; code is left as it is. */
export function moveLinks(at: string, text: string, old: string, next: string, notes: ReadonlySet<string>, anchors = new Map<string, string>()): string {
  const body = withoutCode(text), edits: { start: number; end: number; put: string }[] = [];
  for (const m of body.matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
    const target = resolveHref(at, m[1]!, notes);
    if (target?.path !== old) continue;
    const end = m.index + m[0].length;
    const anchor = target.anchor ?? '';
    const href = hrefTo(at, next, anchors.get(anchor) ?? anchor);
    const put = m[1]!.startsWith('#') ? href.slice(href.indexOf('#')) : href;
    edits.push({ start: end - m[1]!.length, end, put });
  }
  const name = noteName(next), alone = ![...notes].some(p => p !== old && noteName(p) === name);
  for (const m of body.matchAll(WIKI)) {
    const { target } = wikiParts(m[1]!);
    const resolved = resolveWiki(at, target, notes);
    if (resolved?.path !== old) continue;
    const [file, heading] = target.split('#', 2);
    const ref = !file ? '' : file.includes('/') || !alone ? next.slice(0, -3) : name;
    const fragment = heading ? '#' + (anchors.get(slug(heading)) ?? heading) : '';
    edits.push({ start: m.index + 2, end: m.index + 2 + target.length, put: ref + fragment });
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.put + out.slice(e.end);
  return out;
}

/** Notes that can be renamed or deleted in Safe-room: my own memos, but not the links note, whose name the code knows. */
export const isMovable = (path: string, text: string) => path.startsWith(MEMO_DIR) && path !== LINKS_NOTE && !isReadOnly(path, text);
