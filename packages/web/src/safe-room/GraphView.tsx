import { fileType } from '@control-tower/shared/safe-room/links.ts';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { hexRings, MAX_ZOOM, panBy, ringsFor, seed, tick, zoomAt, type Box, type Graph, type Point } from './graph';

const directory = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
type Position = Pick<Point, 'x' | 'y'>;

function curve(a: Position, b: Position) {
  const dx = b.x - a.x, dy = b.y - a.y;
  return 'M' + a.x + ' ' + a.y + ' Q' + ((a.x + b.x) / 2 - dy * .24) + ' ' +
    ((a.y + b.y) / 2 + dx * .24) + ' ' + b.x + ' ' + b.y;
}

// Bend on the opposite side of the chord from the link curve (parent sorts first).
function branch(a: Position, b: Position) {
  const bend = (b.x - a.x) * (b.y - a.y) >= 0 ? ' H' + b.x + ' V' + b.y : ' V' + b.y + ' H' + b.x;
  return 'M' + a.x + ' ' + a.y + bend;
}

const RING = 50; // spacing between hover rings, in graph units at 100%
const radius = (weight: number) => Math.min(4 + Math.sqrt(weight) * 2.2, 15);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Force-directed graph that settles with an animation (or at once when the user prefers reduced motion).
 * Nodes keep their place when the same id shows up again, so switching views moves rather than jumps.
 * Wheel zooms around the cursor, dragging the background pans, and the corner buttons do the same by click.
 * The central view keeps nodes fixed and highlights paths. In the compact view, hovering a node gathers the nodes it links with onto hexagonal rings around it, by name from 12 o'clock
 * clockwise (6 on the first ring, 12 on the next, …), and shows the links as cut while they are gathered.
 * In a graph of documents (docs), the gathered neighbours shrink to one small dot each and show their whole title,
 * and the title, not the dot, opens the document; folders keep their dots and sizes.
 */
export default function GraphView({ graph, folder, view, active, onPick, onVisit, label, docs = false, fill, out = 1, spread = 1, panels, goto, chosen, onSelect }: { graph: Graph; folder?: string | null; view: string; active?: string; onPick: (id: string) => void; onVisit?: (id: string, selected: boolean) => void; label: string; docs?: boolean; fill?: number; out?: number; spread?: number; panels?: (id: string | null) => ReactNode; goto?: { id: string }; chosen?: string; onSelect?: (id: string) => void }) {
  // The layout area in graph units: 340×300 in a side panel, or, with fill, the space the graph is given divided by
  // fill (fill 1.4: everything drawn 1.4 times larger), so a graph filling the centre is not a small one in the middle.
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 340, h: 300 });
  useEffect(() => {
    const el = wrap.current;
    if (!fill || !el) return;
    const fit = () => { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) setSize({ w: Math.round(r.width / fill), h: Math.round(r.height / fill) }); };
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fill]);
  // The layout area is out times the view each way: 100% shows the middle of it, and zooming out reaches 1/out (out 5: 20%).
  const W = size.w * out, H = size.h * out;
  const FULL: Box = useMemo(() => ({ x: (W - size.w) / 2, y: (H - size.h) / 2, w: size.w, h: size.h }), [W, H, size]);
  const minW = size.w / MAX_ZOOM;
  // The wheel listener is attached once, so it reads the area through this, not the values of the render that attached it.
  const area = useRef({ W, H, minW, view: size.w });
  area.current = { W, H, minW, view: size.w };
  const points = useRef(new Map<string, Point>()); // where the layout puts each node
  const shown = useRef(new Map<string, { x: number; y: number }>()); // where it is drawn, easing toward its target
  const alpha = useRef(0);
  const frame = useRef(0);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [, setFrame] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  // In a graph of documents one click (or Enter) selects and a double click (or Enter again) opens; a folder opens at once.
  function pick(id: string) {
    onVisit?.(id, true);
    if (docs) onSelect?.(id); else onPick(id);
  }
  const kept = chosen !== undefined && graph.nodes.some(n => n.id === chosen) ? chosen : null;
  const [box, setBox] = useState<Box>(FULL);
  const zoom = size.w / box.w;
  // Zooming mostly spreads nodes apart; the nodes and names themselves grow only a little (6x zoom = about 1.6x size).
  const nodeScale = zoom ** -0.75;
  const spacing = RING * nodeScale;

  // Only the central view overlays real paths. Keep these out of the layout and link counts.
  const central = folder !== undefined;
  const selected = useMemo(() => {
    if (!central || hover === null || !graph.nodes.some(n => n.id === hover)) return null;
    const parent = directory(hover);
    const links = graph.edges.reduce((sum, e) => sum + (e.source === hover || e.target === hover ? e.weight : 0), 0);
    return { id: hover, links, parent: !docs && hover && graph.nodes.some(n => n.id === parent) ? parent : null };
  }, [central, docs, graph, hover]);
  const near = useMemo(() => {
    const out = new Set<string>();
    if (hover !== null) for (const e of graph.edges) { if (e.source === hover) out.add(e.target); if (e.target === hover) out.add(e.source); }
    return out;
  }, [hover, graph]);
  // The hovered node stays put; its neighbours, in name order, take the ring spots around it.
  const rings = useMemo(() => {
    if (central) return null;
    const centre = hover ? points.current.get(hover) : undefined;
    if (!hover || !centre) return null;
    const order = graph.nodes.filter(n => near.has(n.id)).sort((a, b) => a.label.localeCompare(b.label, 'ko') || a.id.localeCompare(b.id));
    const spots = hexRings(centre.x, centre.y, order.length, spacing);
    return { centre, outer: ringsFor(order.length) * spacing, at: new Map(order.map((n, i) => [n.id, spots[i]!])) };
  }, [central, hover, near, graph, spacing]);
  const live = useRef({ graph, rings });
  live.current = { graph, rings };

  // One animation loop for both the layout settling and the drawn positions easing to their targets.
  const step = useRef(() => {});
  step.current = () => {
    frame.current = 0;
    const { graph: g, rings: r } = live.current;
    if (alpha.current > 0.02) { tick(points.current, g.edges, W, H, alpha.current, spread); alpha.current *= 0.96; }
    const ease = reduced() ? 1 : 0.2;
    let moving = alpha.current > 0.02;
    for (const [id, p] of points.current) {
      const target = r?.at.get(id) ?? p;
      const s = shown.current.get(id) ?? { x: p.x, y: p.y };
      s.x += (target.x - s.x) * ease; s.y += (target.y - s.y) * ease;
      if (Math.abs(target.x - s.x) + Math.abs(target.y - s.y) > 0.2) moving = true; else { s.x = target.x; s.y = target.y; }
      shown.current.set(id, s);
    }
    setFrame(f => f + 1);
    if (moving) frame.current = requestAnimationFrame(() => step.current());
  };
  const kick = () => { if (!frame.current) frame.current = requestAnimationFrame(() => step.current()); };

  useEffect(() => { setBox(FULL); setHover(null); setFocused(null); }, [view, FULL]);
  // A new area: let the layout settle into it again from where the nodes are.
  // The nodes move with the centre first (a measured area can be far larger than the first guess), then settle.
  const centre = useRef({ x: W / 2, y: H / 2 });
  useEffect(() => {
    const dx = W / 2 - centre.current.x, dy = H / 2 - centre.current.y;
    centre.current = { x: W / 2, y: H / 2 };
    for (const p of points.current.values()) { p.x += dx; p.y += dy; }
    for (const p of shown.current.values()) { p.x += dx; p.y += dy; }
    alpha.current = Math.max(alpha.current, 0.5); kick();
  }, [W, H]);
  useEffect(() => {
    points.current = seed(graph.nodes.map(n => n.id), points.current, W, H);
    alpha.current = 1;
    if (reduced()) while (alpha.current > 0.02) { tick(points.current, graph.edges, W, H, alpha.current, spread); alpha.current *= 0.96; }
    kick();
    return () => { cancelAnimationFrame(frame.current); frame.current = 0; };
  }, [graph]);
  useEffect(kick, [rings]);
  // Going to a note from a panel: settle the layout at once, then put the note in the middle and select it.
  useEffect(() => {
    if (!goto || !graph.nodes.some(n => n.id === goto.id)) return;
    while (alpha.current > 0.02) { tick(points.current, graph.edges, W, H, alpha.current, spread); alpha.current *= 0.96; }
    const p = points.current.get(goto.id)!;
    setBox(b => ({ ...b, x: p.x - b.w / 2, y: p.y - b.h / 2 }));
    setHover(goto.id);
    kick();
  }, [goto]);
  // React's wheel handler is passive and cannot stop the panel from scrolling, so listen natively.
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015));
      const fx = (event.clientX - rect.left) / rect.width, fy = (event.clientY - rect.top) / rect.height, { W: w, H: h, minW: m, view: v } = area.current;
      // Crossing 100% stops at exactly 100% once, so the starting size is easy to come back to.
      setBox(b => { const next = zoomAt(b, fx, fy, factor, w, h, m); return (b.w - v) * (next.w - v) < 0 ? zoomAt(b, fx, fy, b.w / v, w, h, m) : next; });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [view, graph.nodes.length > 0]);

  const at = (id: string) => shown.current.get(id) ?? points.current.get(id);
  const parentPoint = selected?.parent != null ? at(selected.parent) : undefined;
  const childPoint = selected && at(selected.id);
  const button = (factor: number) => setBox(b => zoomAt(b, 0.5, 0.5, factor, W, H, minW));
  if (!graph.nodes.length) return <p className="sr-muted sr-graph-empty" ref={wrap as never}>그릴 노드가 없습니다.</p>;
  return <div className="sr-graph-wrap" ref={wrap}>
    <svg ref={svg} key={view} className="sr-graph" viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} role="group" aria-label={label}
      data-docs={docs || undefined} data-hover={hover !== null ? '' : undefined} data-rings={rings ? '' : undefined} data-dense={graph.nodes.length > 20 && zoom < 1.8 ? '' : undefined}
      onPointerDown={e => { if (e.button !== 0 || (e.target as Element).closest('.sr-node')) return; drag.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => {
        const rect = e.currentTarget.getBoundingClientRect();
        const d = drag.current;
        if (d) {
          setBox(b => panBy(b, (e.clientX - d.x) / rect.width, (e.clientY - d.y) / rect.height, W, H, minW));
          d.x = e.clientX; d.y = e.clientY;
          return;
        }
        // The rings stay while the pointer is over them, so a neighbour sliding under it does not take over.
        if (rings) {
          const gx = box.x + (e.clientX - rect.left) / rect.width * box.w, gy = box.y + (e.clientY - rect.top) / rect.height * box.h;
          if (Math.hypot(gx - rings.centre.x, gy - rings.centre.y) > rings.outer + spacing * 0.7) setHover(null);
        }
      }}
      onPointerLeave={() => { if (!drag.current) setHover(docs ? kept : focused); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onDoubleClick={e => { if (!(e.target as Element).closest('.sr-node')) setBox(FULL); }}>
      {graph.edges.map(e => {
        const a = at(e.source), b = at(e.target);
        if (!a || !b) return null;
        const key = e.source + '\0' + e.target;
        const className = e.source === hover || e.target === hover ? 'sr-edge on' : 'sr-edge';
        return central ? <path key={key} d={curve(a, b)} className={className}/> :
          <line key={key} x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={Math.min(0.8 + Math.log(e.weight + 1), 3.5)} className={className}/>;
      })}
      {parentPoint && childPoint && <path className="sr-folder-path" d={branch(parentPoint, childPoint)}/>}
      {graph.nodes.map(n => { const p = at(n.id); if (!p) return null;
        // A gathered document: one size for all (3/4 of the smallest dot), so the titles, not the weights, stand out.
        const titled = docs && (central ? near.has(n.id) : !!rings?.at.has(n.id));
        const r = titled && !central ? radius(1) * 0.75 : radius(n.weight);
        const state = n.id === hover ? 'hover' : n.id === active ? 'active' : near.has(n.id) ? 'near' : undefined;
        return <g key={n.id} className="sr-node" data-kind={n.kind} data-ext={docs ? fileType(n.id) : undefined} data-state={state} data-parent={selected?.parent === n.id ? '' : undefined} data-titled={titled ? '' : undefined} data-chosen={kept === n.id ? '' : undefined} aria-pressed={docs ? kept === n.id : undefined} transform={`translate(${p.x} ${p.y}) scale(${nodeScale})`} tabIndex={0} role="button" aria-label={`${n.label} (${n.id || '루트'})`}
          onClick={() => pick(n.id)} onDoubleClick={() => { if (docs) onPick(n.id); }}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (docs && kept === n.id && e.key === 'Enter') onPick(n.id); else pick(n.id); } }}
          // Pressing a gathered title must not focus it: focus would make it the new centre and move it before the click lands.
          onMouseDown={e => { if (titled) e.preventDefault(); }}
          onMouseEnter={() => { onVisit?.(n.id, false); if (!rings) setHover(n.id); }}
          onMouseLeave={() => { if (central && !docs) setHover(focused); }}
          onFocus={() => { onVisit?.(n.id, false); setFocused(n.id); setHover(n.id); }}
          onBlur={() => { setFocused(null); setHover(kept); }}>
          <title>{n.id || '루트'}</title>
          <circle r={r}/>
          <text y={r + 10}>{titled || n.label.length <= 18 ? n.label : n.label.slice(0, 17) + '…'}</text>
        </g>; })}
    </svg>
    {panels ? panels(kept) : central && <>
      <div className="sr-legend-panel sr-legend-top">
        <strong>폴더 보기</strong>
        <span><i className="sr-key-path"/>폴더 경로</span>
        <span><i className="sr-key-link"/>문서 연결</span>
      </div>
      <div className="sr-legend-panel sr-legend-bottom" role="status">
        <strong>위치</strong>
        {selected ? <>
          <div className="sr-location">{selected.id || '루트'}</div>
          <span>문서 연결 {selected.links}건</span>
        </> : <div>폴더에 마우스를 올리거나 Tab 키로 선택하세요.</div>}
      </div>
    </>}
    <div className="sr-zoom" role="group" aria-label="그래프 확대·축소" data-ui-id="safe-room.right.graph.zoom" data-ui-info="그래프 확대·축소·맞춤(휠·끌기·더블클릭도 가능)">
      <button type="button" aria-label="확대" title="확대 (휠 위로)" disabled={zoom >= MAX_ZOOM - 0.01} onClick={() => button(1.4)}>+</button>
      <button type="button" aria-label="축소" title="축소 (휠 아래로)" disabled={zoom <= 1 / out + 0.01} onClick={() => button(1 / 1.4)}>−</button>
      <button type="button" aria-label="처음 크기" title="처음 크기 100% (빈 곳 더블클릭)" disabled={Math.abs(zoom - 1) < 0.01 && box.x === FULL.x && box.y === FULL.y} onClick={() => setBox(FULL)}>⤢</button>
      <span aria-live="polite">{Math.round(zoom * 100)}%</span>
    </div>
  </div>;
}
