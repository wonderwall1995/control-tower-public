import type { Workbench } from '../workbench/api';
import { guessArea, slice, type Board, type Part, type Range } from './board';
import { isForm } from './marks';

export function makePart(space: Workbench, path: string, range: Range, code: string, label: string, note = ''): Part {
  return {
    id: crypto.randomUUID(), path, start: range.start, end: range.end, label, note, code: slice(code, range),
    area: guessArea(path), scopes: [], behaviors: [], added: { commit: space.commit, at: new Date().toISOString() },
    ...(isForm(path, code, range) ? { form: true } : {}),
  };
}

/** A piece made on the base commit joins the library. On a newer commit it stays in that layer. */
export function addParts(board: Board, commit: string, parts: Part[]): Board | string {
  if (!board.base || board.base === commit) return { ...board, base: commit, library: [...parts, ...board.library] };
  if (board.draft.parts.length && board.draft.commit !== commit)
    return '다른 커밋(' + board.draft.commit.slice(0, 8) + ')의 새 층이 남아 있습니다. 합치거나 지운 뒤 만드세요.';
  return { ...board, draft: { commit, parts: [...parts, ...board.draft.parts] } };
}

/** Changes one piece wherever a copy of it is. */
export function amend(board: Board, id: string, change: (part: Part) => Part): Board {
  const map = (list: Part[]) => list.map((p) => (p.id === id ? change(p) : p));
  return {
    ...board, library: map(board.library), parts: map(board.parts),
    saved: board.saved.map((item) => ({ ...item, parts: map(item.parts) })),
    draft: { ...board.draft, parts: map(board.draft.parts) },
  };
}

/** Deletes a piece from the library, the drafts and every assembly. */
export function remove(board: Board, id: string): Board {
  const keep = (list: Part[]) => list.filter((p) => p.id !== id);
  const library = keep(board.library), draft = { ...board.draft, parts: keep(board.draft.parts) };
  return {
    ...board, library, draft, parts: keep(board.parts),
    saved: board.saved.map((item) => ({ ...item, parts: keep(item.parts) })),
    axes: board.axes.map((a) => ({ ...a, layers: a.layers.map((l) => ({ ...l, ids: l.ids.filter((x) => x !== id) })) })),
    base: library.length || draft.parts.length ? board.base : '',
  };
}

/** Pieces that older versions left in this browser for the commit being viewed. */
export function browserParts(space: Workbench): Part[] {
  try {
    const key = 'control-tower:bp:assembly:' + space.repo + '@' + space.commit + (space.copy ? ':' + space.id : '');
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as { library?: (Part & { test?: string })[] } | null;
    return (saved?.library ?? []).map((old) => ({
      id: crypto.randomUUID(), path: old.path, start: old.start, end: old.end, label: old.label, note: old.note,
      code: old.code, area: guessArea(old.path), scopes: [],
      behaviors: old.test ? [{ id: crypto.randomUUID(), text: old.label, spec: '', tcs: [old.test] }] : [],
      added: { commit: space.commit, at: new Date().toISOString() },
    }));
  } catch {
    return [];
  }
}
