import { LINKS_NOTE, type NoteKind } from '@control-tower/shared/safe-room/links.ts';
import type { ReasonLink } from '@control-tower/shared/safe-room/reasons.ts';
import type { NoteSummary } from './api';

export type GraphNode = { id: string; label: string; kind: NoteKind; weight: number };
export type GraphEdge = { source: string; target: string; weight: number };
export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };
export type Outside = { folder: string; notes: NoteSummary[] };

/** The folder a note belongs to in the graph; a task's sessions/ folder counts as the task folder itself. */
export function folderOf(path: string): string {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  return dir === 'sessions' ? '' : dir.endsWith('/sessions') ? dir.slice(0, -'/sessions'.length) : dir;
}

export const folderLabel = (folder: string) => folder === '' ? '루트' : folder.slice(folder.lastIndexOf('/') + 1);
const noteLabel = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');
const pair = (a: string, b: string) => a < b ? `${a}\0${b}` : `${b}\0${a}`;

function edgesOf(weights: Map<string, number>): GraphEdge[] {
  return [...weights].map(([key, weight]) => { const [source, target] = key.split('\0') as [string, string]; return { source, target, weight }; });
}

/** Folders as nodes (weight = notes inside), edges = links between notes of two folders, both directions counted together. */
export function folderGraph(notes: NoteSummary[]): Graph {
  const nodes = new Map<string, GraphNode>();
  const folder = new Map(notes.map(n => [n.path, folderOf(n.path)]));
  for (const n of notes) {
    const f = folder.get(n.path)!;
    const node = nodes.get(f) ?? { id: f, label: folderLabel(f), kind: n.kind, weight: 0 };
    node.weight++;
    nodes.set(f, node);
  }
  const weights = new Map<string, number>();
  for (const n of notes) for (const link of n.links) {
    const a = folder.get(n.path)!, b = folder.get(link);
    if (b !== undefined && a !== b) weights.set(pair(a, b), (weights.get(pair(a, b)) ?? 0) + 1);
  }
  return { nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)), edges: edgesOf(weights) };
}

/**
 * Notes of one folder as nodes, edges = links between them (weight = backlink count inside). Notes elsewhere that
 * link to or from this folder are listed by their folder instead of drawn.
 */
export function docGraph(notes: NoteSummary[], folder: string): Graph & { outside: Outside[] } {
  const inside = notes.filter(n => folderOf(n.path) === folder);
  const ids = new Set(inside.map(n => n.path));
  const weights = new Map<string, number>();
  const linked = new Set<string>();
  for (const n of notes) for (const link of n.links) {
    if (ids.has(n.path) && ids.has(link)) weights.set(pair(n.path, link), 1);
    else if (ids.has(n.path)) linked.add(link);
    else if (ids.has(link)) linked.add(n.path);
  }
  const incoming = new Map<string, number>();
  for (const n of inside) for (const link of n.links) if (ids.has(link)) incoming.set(link, (incoming.get(link) ?? 0) + 1);
  const groups = new Map<string, NoteSummary[]>();
  for (const n of notes) if (linked.has(n.path)) groups.set(folderOf(n.path), [...(groups.get(folderOf(n.path)) ?? []), n]);
  return {
    nodes: inside.map(n => ({ id: n.path, label: noteLabel(n.path), kind: n.kind, weight: 1 + (incoming.get(n.path) ?? 0) })).sort((a, b) => a.id.localeCompare(b.id)),
    edges: edgesOf(weights),
    outside: [...groups].map(([f, list]) => ({ folder: f, notes: list.sort((a, b) => a.path.localeCompare(b.path)) })).sort((a, b) => a.folder.localeCompare(b.folder)),
  };
}

export type Point = { x: number; y: number; vx: number; vy: number };

/** Start positions: nodes seen before keep theirs, new ones spread on a spiral around the centre. */
export function seed(ids: string[], previous: ReadonlyMap<string, Point>, width: number, height: number): Map<string, Point> {
  const out = new Map<string, Point>();
  ids.forEach((id, i) => {
    const old = previous.get(id);
    const angle = i * 2.39996; // golden angle: even spread without randomness
    const radius = 12 + 9 * Math.sqrt(i);
    out.set(id, old ? { ...old, vx: 0, vy: 0 } : { x: width / 2 + radius * Math.cos(angle), y: height / 2 + radius * Math.sin(angle), vx: 0, vy: 0 });
  });
  return out;
}

/** One step of a small force layout: nodes repel, links pull to a rest length, everything drifts to the centre. spread > 1 lays them wider apart. */
export function tick(points: Map<string, Point>, edges: GraphEdge[], width: number, height: number, alpha: number, spread = 1): void {
  const list = [...points.values()];
  const repel = 1400 * spread * spread * alpha, rest = 70 * spread, pull = 0.05 * alpha, gravity = 0.015 * alpha, margin = 18;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i]!, b = list[j]!;
    let dx = a.x - b.x, dy = a.y - b.y;
    if (dx === 0 && dy === 0) { dx = 0.1 * (i - j); dy = 0.1; }
    const d2 = Math.max(dx * dx + dy * dy, 25), d = Math.sqrt(d2), f = repel / d2;
    a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
  }
  for (const e of edges) {
    const a = points.get(e.source), b = points.get(e.target);
    if (!a || !b) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.max(Math.hypot(dx, dy), 1);
    const f = (d - rest) * pull * Math.min(1 + Math.log(e.weight), 3);
    a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
  }
  for (const p of list) {
    p.vx += (width / 2 - p.x) * gravity; p.vy += (height / 2 - p.y) * gravity;
    p.vx *= 0.6; p.vy *= 0.6;
    p.x = Math.min(width - margin, Math.max(margin, p.x + p.vx));
    p.y = Math.min(height - margin, Math.max(margin, p.y + p.vy));
  }
}

/** The part of the graph on screen, in graph units. Zoom keeps the point under the cursor in place. */
export type Box = { x: number; y: number; w: number; h: number };
export const MAX_ZOOM = 6;

// minW: the narrowest view allowed (the most zoomed in); by default the whole width over MAX_ZOOM.
function clampBox(box: Box, width: number, height: number, minW = width / MAX_ZOOM): Box {
  const w = Math.min(width, Math.max(minW, box.w)), h = w * height / width;
  return { x: Math.min(width - w, Math.max(0, box.x)), y: Math.min(height - h, Math.max(0, box.y)), w, h };
}

/** Zoom by `factor` (>1 in, <1 out) around the point at fractions fx, fy of the view. */
export function zoomAt(box: Box, fx: number, fy: number, factor: number, width: number, height: number, minW = width / MAX_ZOOM): Box {
  const px = box.x + fx * box.w, py = box.y + fy * box.h;
  const w = Math.min(width, Math.max(minW, box.w / factor)), h = w * height / width;
  return clampBox({ x: px - fx * w, y: py - fy * h, w, h }, width, height, minW);
}

/** Move the view by fractions of its own size (a drag of dx, dy pixels on a view dx/px wide). */
export const panBy = (box: Box, fx: number, fy: number, width: number, height: number, minW = width / MAX_ZOOM): Box =>
  clampBox({ ...box, x: box.x - fx * box.w, y: box.y - fy * box.h }, width, height, minW);
/**
 * Spots on hexagonal rings around (cx, cy): ring 1 is a regular hexagon of 6 corners, ring k holds 6k spots (corners
 * plus evenly spaced points along each side). Every ring starts at 12 o'clock and runs clockwise (screen y grows down).
 */
export function hexRings(cx: number, cy: number, count: number, spacing: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let k = 1; out.length < count; k++) {
    const corner = (i: number) => { const a = -Math.PI / 2 + i * Math.PI / 3; return { x: cx + k * spacing * Math.cos(a), y: cy + k * spacing * Math.sin(a) }; };
    for (let side = 0; side < 6 && out.length < count; side++) {
      const a = corner(side), b = corner(side + 1);
      for (let j = 0; j < k && out.length < count; j++) out.push({ x: a.x + (b.x - a.x) * j / k, y: a.y + (b.y - a.y) * j / k });
    }
  }
  return out;
}

/** Rings needed for `count` spots: 6, 18, 36, … fit in 1, 2, 3, … rings. */
export const ringsFor = (count: number) => { let k = 0; while (3 * k * (k + 1) < count) k++; return k; };
export type Related = { path: string; score: number; reasons: number; links: number; tags: number };

/** Notes tied to `path`, strongest first: a written reason 4, a link 2 per direction, a shared tag 1 (3 at most). */
export function related(path: string, notes: NoteSummary[], reasons: ReasonLink[]): Related[] {
  const self = notes.find(n => n.path === path);
  if (!self) return [];
  return notes.filter(n => n.path !== path && n.path !== LINKS_NOTE).map(n => {
    const why = reasons.filter(({ from, to, cycle }) => !cycle && from.state === 'ok' && to.state === 'ok' &&
      ((from.path === path && to.path === n.path) || (to.path === path && from.path === n.path))).length;
    const links = Number(self.links.includes(n.path)) + Number(n.links.includes(path));
    const tags = self.tags.filter(t => n.tags.includes(t)).length;
    return { path: n.path, score: why * 4 + links * 2 + Math.min(tags, 3), reasons: why, links, tags };
  }).filter(r => r.score > 0).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

/** The notes looked at, in order, and where the reader is among them. */
export type Trail = { list: string[]; at: number };

/** Like a browser's history: a new note drops what was ahead; the current one is not repeated. */
export function visit(trail: Trail, path: string): Trail {
  if (trail.list[trail.at] === path) return trail;
  const list = [...trail.list.slice(0, trail.at + 1), path].slice(-50);
  return { list, at: list.length - 1 };
}
