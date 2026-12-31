/** Pure logic of the Blue-Print board (REQ-0095): pieces, their new-commit layer and what test cases (TC) cover. */
import { carve, linkLines } from './marks.ts';

export const areas = ['UI', 'API', 'DB', '기타'] as const;
export type Area = (typeof areas)[number];
export type Stamp = { commit: string; at: string };
export type Behavior = { id: string; text: string; spec: string; tcs: string[]; stale?: boolean };
export type Part = {
  id: string;
  path: string;
  start: number;
  end: number;
  label: string;
  note: string;
  code: string;
  area: Area;
  scopes: string[];
  behaviors: Behavior[];
  added: Stamp;
  updated?: Stamp;
  state?: 'changed' | 'gone';
  /** Only declares shapes, so it needs no test case of its own. */
  form?: boolean;
  /** Kept as a piece, but what it means is still open. */
  unclear?: boolean;
  why?: string;
  /** Pieces of one file shown and handled together. */
  bundle?: { id: string; name: string };
};
export type Axis = { name: string; layers: { name: string; ids: string[] }[] };
export type Board = {
  version: 1;
  repo: string;
  /** The commit the line numbers of `library` belong to. */
  base: string;
  target: string;
  parts: Part[];
  saved: { target: string; parts: Part[] }[];
  library: Part[];
  /** Pieces made while a newer commit is open. They join `library` when the layer is merged. */
  draft: { commit: string; parts: Part[] };
  axes: Axis[];
};
export type Range = { start: number; end: number };
export type Change = { id: string; status: 'same' | 'changed' | 'gone'; start: number; end: number; code: string };
export type NewRange = Range & { path: string; code: string };

export const emptyBoard = (repo: string): Board => ({
  version: 1, repo, base: '', target: '', parts: [], saved: [], library: [], draft: { commit: '', parts: [] }, axes: [],
});

export function guessArea(path: string): Area {
  const p = path.toLowerCase();
  if (/schema|prisma|migration|(^|\/)(db|database|models?|entit(y|ies)|repositor(y|ies)|dao)(\/|\.)|\.sql$/.test(p)) return 'DB';
  if (/(^|\/)(api|routes?|server|controllers?|services?|backend|handlers?)(\/|\.)/.test(p)) return 'API';
  if (/\.(tsx|jsx|vue|svelte|css|scss|html)$|(^|\/)(components?|pages?|views?|screens?|widgets?|ui)\//.test(p)) return 'UI';
  return '기타';
}

export const split = (code: string) => code.replace(/\r\n?/g, '\n').split('\n');
export const slice = (code: string, range: Range) => split(code).slice(range.start - 1, range.end).join('\n');
const meaningful = (line: string) => /[\p{L}\p{N}]/u.test(line);

/** Where a piece of the base commit is in another version of its file. */
export function locate(part: Part, code: string | null): Change {
  const gone: Change = { id: part.id, status: 'gone', start: part.start, end: part.end, code: part.code };
  if (code === null) return gone;
  const lines = split(code), block = split(part.code), size = block.length;
  const near = (list: number[]) => list.sort((a, b) => Math.abs(a - (part.start - 1)) - Math.abs(b - (part.start - 1)))[0];
  const exact: number[] = [];
  for (let i = 0; i + size <= lines.length; i++) if (block.every((line, j) => lines[i + j] === line)) exact.push(i);
  if (exact.length) {
    const at = near(exact);
    return { id: part.id, status: 'same', start: at + 1, end: at + size, code: part.code };
  }
  const found = (from: number, to: number): Change => ({
    id: part.id, status: 'changed', start: from + 1, end: to + 1, code: lines.slice(from, to + 1).join('\n'),
  });
  // Same first line (usually the declaration): take up to the old last line, or the old length.
  const first = block.find(meaningful), last = [...block].reverse().find(meaningful);
  const heads = lines.flatMap((line, i) => line === first ? [i] : []);
  if (first !== undefined && heads.length) {
    const from = near(heads);
    let to = -1;
    for (let i = from; i < Math.min(lines.length, from + size * 2); i++)
      if (lines[i] === last && (to < 0 || Math.abs(i - from - size) < Math.abs(to - from - size))) to = i;
    return found(from, to < 0 ? Math.min(lines.length - 1, from + size - 1) : to);
  }
  // Otherwise the window that keeps the most lines, when at least half survive.
  const old = new Set(block.filter(meaningful));
  let best = -1, score = 0;
  for (let i = 0; i < lines.length; i++) {
    const hit = new Set(lines.slice(i, i + size).filter((line) => old.has(line))).size;
    if (hit > score) { best = i; score = hit; }
  }
  if (old.size && score * 2 >= old.size) return found(best, Math.min(lines.length - 1, best + size - 1));
  return gone;
}

/** Runs of consecutive picked lines. Blank and brace-only lines join a run but never start one. */
function runs(lines: string[], picked: (index: number) => boolean, breaks: ReadonlySet<number> = new Set()) {
  const result: Range[] = [];
  let start = -1, end = -1;
  const flush = () => { if (start >= 0) result.push({ start: start + 1, end: end + 1 }); start = -1; };
  lines.forEach((line, i) => {
    if (breaks.has(i + 1)) flush();
    if (!picked(i)) { if (meaningful(line)) flush(); return; }
    if (!meaningful(line)) return;
    if (start < 0) start = i;
    end = i;
  });
  flush();
  return result;
}

/** Lines of a file that no piece holds. `boundaries` are first lines of top-level statements. */
export function gaps(code: string, held: Range[], boundaries: number[] = []) {
  return runs(split(code), (i) => !held.some((r) => i + 1 >= r.start && i + 1 <= r.end), new Set(boundaries));
}

/** Lines the new version has that the old one did not (counted per identical line). */
export function added(before: string, after: string) {
  const left = new Map<string, number>();
  for (const line of split(before)) left.set(line, (left.get(line) ?? 0) + 1);
  const lines = split(after);
  const fresh = lines.map((line) => {
    const count = left.get(line) ?? 0;
    if (count) left.set(line, count - 1);
    return !count;
  });
  return runs(lines, (i) => fresh[i]);
}

/** Pieces whose line numbers belong to an earlier commit than the one viewed. */
const behind = (board: Board, commit: string) => [...board.library, ...(board.draft.commit === commit ? [] : board.draft.parts)];

/** The new layer: what happened to each piece, and new code that no piece holds. */
export function layerOf(board: Board, commit: string, now: Map<string, string | null>, before: Map<string, string | null>) {
  const older = behind(board, commit);
  const changes = older.filter((p) => p.state !== 'gone').map((p) => locate(p, now.get(p.path) ?? null));
  const fresh: NewRange[] = [];
  for (const [path, code] of now) {
    const old = before.get(path);
    if (code === null || old === null || old === undefined) continue;
    const links = linkLines(path, code);
    const held: Range[] = [
      ...changes.filter((c) => c.status !== 'gone' && older.some((p) => p.id === c.id && p.path === path)),
      ...(board.draft.commit === commit ? board.draft.parts.filter((p) => p.path === path) : []),
    ];
    for (const range of added(old, code))
      for (const gap of gaps(code, held)) {
        const start = Math.max(range.start, gap.start), end = Math.min(range.end, gap.end);
        if (start <= end) for (const run of carve(code, { start, end }, links)) fresh.push({ path, ...run, code: slice(code, run) });
      }
  }
  return { changes, fresh };
}

/** Accepts the layer: pieces move to the new lines, TC links of changed code wait for a recheck. */
export function merge(board: Board, changes: Change[], commit: string, at: string): Board {
  const byId = new Map(changes.map((c) => [c.id, c]));
  const move = (part: Part): Part => {
    const change = byId.get(part.id);
    if (!change) return part;
    if (change.status === 'same') return { ...part, start: change.start, end: change.end };
    const behaviors = part.behaviors.map((b) => ({ ...b, stale: true }));
    if (change.status === 'gone') return { ...part, state: 'gone', behaviors, updated: { commit, at } };
    return { ...part, start: change.start, end: change.end, code: change.code, state: 'changed', behaviors, updated: { commit, at } };
  };
  // A draft of this commit is already in place; one left from an earlier commit moves like the rest.
  const draft = board.draft.commit === commit ? board.draft.parts : board.draft.parts.map(move);
  return {
    ...board,
    base: commit,
    parts: board.parts.map(move),
    saved: board.saved.map((item) => ({ ...item, parts: item.parts.map(move) })),
    library: [...draft, ...board.library.map(move)],
    draft: { commit: '', parts: [] },
  };
}

export const scopesOf = (board: Board) => [...new Set(board.library.flatMap((p) => p.scopes))].sort();

/** Code scope is the denominator; test coverage is the part of it that test cases claim. Stale links do not count.
 * A form piece without behaviours stays in the scope but is not counted as something to test. */
export function coverage(parts: Part[]) {
  const live = parts.filter((p) => p.state !== 'gone');
  const behaviors = live.flatMap((part) => part.behaviors.map((behavior) => ({ part, behavior })));
  const covered = behaviors.filter((b) => b.behavior.tcs.length && !b.behavior.stale);
  const counted = live.filter((p) => !p.form || p.behaviors.length);
  return {
    pieces: live.length,
    lines: live.reduce((sum, p) => sum + p.end - p.start + 1, 0),
    files: new Set(live.map((p) => p.path)).size,
    areas: areas.map((area) => ({ area, pieces: live.filter((p) => p.area === area).length })),
    behaviors: behaviors.length,
    covered: covered.length,
    counted: counted.length,
    coveredPieces: counted.filter((p) => p.behaviors.length && p.behaviors.every((b) => b.tcs.length && !b.stale)).length,
    forms: live.length - counted.length,
    unclear: live.filter((p) => p.unclear),
    specified: behaviors.filter((b) => b.behavior.spec.trim()).length,
    uncovered: behaviors.filter((b) => !b.behavior.tcs.length),
    stale: behaviors.filter((b) => b.behavior.tcs.length && b.behavior.stale),
    undocumented: counted.filter((p) => !p.behaviors.length),
    gone: parts.filter((p) => p.state === 'gone'),
  };
}
