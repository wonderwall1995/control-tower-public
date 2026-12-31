import { useEffect, useRef, useState } from 'react';
import { useDraggable } from '../key-tagger/hooks/useDraggable';
import { useOverlayClose } from '../key-tagger/hooks/useOverlayClose';
import type { Workbench } from '../workbench/api';
import { areas, scopesOf, type Board, type Part } from './board';
import { useLayer } from './useBoard';
import './iso.css';

type Plane = { name: string; fill: (part: Part) => string | null };
const color = { scope: '#4887cc', full: '#3f9b62', some: '#d99a2b', stale: '#d05a4a', none: '#9aa3ad' };
const legend = [['범위', color.scope], ['충족', color.full], ['일부·새 파편', color.some], ['변경·재확인', color.stale], ['TC 없음', color.none]];
const W = 76, H = 38;

function testFill(part: Part) {
  if (part.behaviors.some((b) => b.stale && b.tcs.length)) return color.stale;
  const covered = part.behaviors.filter((b) => b.tcs.length).length;
  if (!covered) return color.none;
  return covered === part.behaviors.length ? color.full : color.some;
}

/** Isometric view: a piece keeps its place (area column, row) on every layer. Laid out like KT's Tagging window. */
export function IsoView({ board, space, save, show, close }: {
  board: Board;
  space: Workbench;
  save: (board: Board) => void;
  show: (part: Part) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const dismiss = () => dialog.current?.close();
  const { handleProps, cardStyle } = useDraggable();
  const changes = useLayer(board, space).layer?.changes;
  const backdrop = useOverlayClose(dismiss);
  const [view, setView] = useState('measure');
  const [spread, setSpread] = useState(160);
  const [scope, chooseScope] = useState('');
  const [picked, pickLayer] = useState('');
  const [axisName, nameAxis] = useState('');
  const [layerName, nameLayer] = useState('');
  const everything = [...board.library, ...board.draft.parts];
  const parts = scope ? everything.filter((p) => p.scopes.includes(scope)) : everything;
  const axis = board.axes.find((a) => 'axis:' + a.name === view);
  const layer = axis?.layers.find((l) => l.name === picked) ?? axis?.layers[0];
  const fresh = new Set(board.draft.parts.map((p) => p.id));
  const moved = new Map(changes?.map((c) => [c.id, c.status]));
  // While a layer is pending the comparison says what changed; after a merge the stamps do.
  const changed = (p: Part) => (changes ? moved.has(p.id) && moved.get(p.id) !== 'same' : p.updated?.commit === board.base);
  const newest = (p: Part) => (changes ? fresh.has(p.id) : p.added.commit === board.base && board.library.some((o) => o.added.commit !== board.base));
  const planes: Plane[] = axis
    ? axis.layers.map((l) => ({ name: l.name, fill: (p) => (l.ids.includes(p.id) ? color.scope : null) }))
    : view === 'change'
      ? [
          { name: '기준', fill: (p) => (newest(p) ? null : color.scope) },
          { name: '새 변경', fill: (p) => (changed(p) ? color.stale : newest(p) ? color.some : null) },
        ]
      : [
          { name: '코드 범위', fill: () => color.scope },
          { name: '기획', fill: (p) => (p.behaviors.some((b) => b.spec.trim()) ? color.full : null) },
          { name: '테스트', fill: testFill },
        ];
  const cells = areas.flatMap((area, column) => parts.filter((p) => p.area === area).map((part, row) => ({ part, column, row })));
  const rows = Math.max(1, ...cells.map((c) => c.row + 1));
  const at = (column: number, row: number) => ({ x: ((column - row) * W) / 2, y: ((column + row) * H) / 2 });
  const diamond = (x: number, y: number, w: number, h: number) =>
    `M${x} ${y - h / 2} L${x + w / 2} ${y} L${x} ${y + h / 2} L${x - w / 2} ${y} Z`;
  const floor = [at(-0.5, -0.5), at(areas.length - 0.5, -0.5), at(areas.length - 0.5, rows - 0.5), at(-0.5, rows - 0.5)]
    .map((p, i) => (i ? 'L' : 'M') + p.x + ' ' + p.y).join(' ') + ' Z';
  const minX = -(rows * W) / 2 - 90, width = (areas.length * W) / 2 + 40 - minX;
  const top = -Math.max(0, planes.length - 1) * spread - H * 2, height = ((areas.length + rows) * H) / 2 + H * 2 - top;

  function addAxis() {
    const name = axisName.trim();
    if (!name || board.axes.some((a) => a.name === name)) return;
    save({ ...board, axes: [...board.axes, { name, layers: [] }] });
    setView('axis:' + name);
    nameAxis('');
  }
  function update(layers: NonNullable<typeof axis>['layers']) {
    save({ ...board, axes: board.axes.map((a) => (a === axis ? { ...a, layers } : a)) });
  }
  function addLayer() {
    const name = layerName.trim();
    if (!axis || !name || axis.layers.some((l) => l.name === name)) return;
    update([...axis.layers, { name, ids: [] }]);
    pickLayer(name);
    nameLayer('');
  }
  function dropAxis(name: string) {
    if (!window.confirm('Z축 "' + name + '"을 삭제할까요?')) return;
    save({ ...board, axes: board.axes.filter((a) => a.name !== name) });
    if (view === 'axis:' + name) setView('measure');
  }
  function place(id: string, on: boolean) {
    if (!axis || !layer) return;
    update(axis.layers.map((l) => (l !== layer ? l : { ...l, ids: on ? [...l.ids, id] : l.ids.filter((x) => x !== id) })));
  }
  function open(part: Part) {
    show(part);
    dismiss();
  }
  const views = [
    { id: 'measure', name: '계측', hint: '코드 범위 · 기획 · 테스트', own: '' },
    { id: 'change', name: '변경', hint: '기준 · 새 변경', own: '' },
    ...board.axes.map((a) => ({ id: 'axis:' + a.name, name: a.name, hint: '내 Z축 · 층 ' + a.layers.length, own: a.name })),
  ];

  return (
    <dialog ref={dialog} className="bp-iso" style={cardStyle} aria-label="분해도" data-ui-id="blue-print.iso" onClose={close} {...backdrop}>
      <div className="bp-iso-card">
        {/* The header drags the window, except where something is typed. */}
        <div className="bp-iso-head" onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('form')) handleProps.onMouseDown(e); }}>
          <span>분해도</span>
          <div className="bp-iso-axes" role="group" aria-label="Z축">
            {views.map((v) => (
              <div key={v.id} className="bp-iso-tab" data-active={view === v.id}>
                <button title={v.hint} aria-pressed={view === v.id} onClick={() => setView(v.id)}>{v.name}</button>
                {v.own && <button aria-label={v.own + ' Z축 삭제'} onClick={() => dropAxis(v.own)}>×</button>}
              </div>
            ))}
          </div>
          <form className="bp-iso-add" onSubmit={(e) => { e.preventDefault(); addAxis(); }}>
            <input aria-label="새 Z축 이름" placeholder="새 Z축 (예. 검증 관점)" value={axisName} maxLength={40} onChange={(e) => nameAxis(e.target.value)} />
            <button disabled={!axisName.trim()}>추가</button>
          </form>
          <div className="bp-iso-legend" aria-label="색 설명">
            {legend.map(([name, fill]) => <span key={name}><i style={{ background: fill }} />{name}</span>)}
          </div>
          <button className="bp-iso-close" aria-label="닫기" onClick={dismiss}>✕</button>
        </div>
        <div className="bp-iso-bar">
          {['', ...scopesOf(board)].map((s) => (
            <button key={s} className="bp-iso-pill" aria-pressed={scope === s} onClick={() => chooseScope(s)}>{s || '전체'}</button>
          ))}
          <label className="bp-iso-spread">층 간격<input type="range" min={0} max={320} value={spread} onChange={(e) => setSpread(+e.target.value)} /></label>
        </div>
        <div className="bp-iso-pane">
          <div className="bp-iso-left">
            <div className="bp-iso-title">파편 <small>{parts.length}</small></div>
            <div className="bp-iso-list">
              {layer && <small className="bp-iso-note">체크하면 "{layer.name}" 층에 놓입니다.</small>}
              {areas.filter((area) => parts.some((p) => p.area === area)).map((area) => (
                <div key={area} className="bp-iso-group">
                  <div className="bp-iso-title">{area} <small>{parts.filter((p) => p.area === area).length}</small></div>
                  {parts.filter((p) => p.area === area).map((part) => (
                    <div key={part.id} className="bp-iso-item">
                      {layer && <input type="checkbox" aria-label={part.label + ' 층에 놓기'} checked={layer.ids.includes(part.id)} onChange={(e) => place(part.id, e.target.checked)} />}
                      <button title={part.path} disabled={part.state === 'gone'} onClick={() => open(part)}>
                        <i style={{ background: testFill(part) }} /><span>{part.label}</span><small>{part.behaviors.length}</small>
                      </button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
          <div className="bp-iso-canvas">
            {!parts.length ? <p>파편을 만들면 여기에 층으로 보입니다.</p> : !planes.length ? <p>왼쪽에서 층을 추가하세요.</p> : (
              <svg style={{ width: '100%', height: '100%', maxWidth: width * 1.8, maxHeight: height * 1.8 }} viewBox={`${minX} ${top} ${width} ${height}`}>
                {planes.map((plane, z) => (
                  <g key={plane.name} transform={`translate(0 ${-z * spread})`}>
                    <path d={floor} fill="var(--ct-surface-2)" fillOpacity={0.55} stroke="var(--ct-border-2)" />
                    <text x={at(-0.5, rows - 0.5).x - 6} y={at(-0.5, rows - 0.5).y} textAnchor="end" fill="currentColor">{plane.name}</text>
                    {z === planes.length - 1 && areas.map((area, column) => (
                      <text key={area} x={at(column, -1).x} y={at(column, -1).y} textAnchor="middle" fill="currentColor">{area}</text>
                    ))}
                    {cells.map(({ part, column, row }) => {
                      const p = at(column, row), fill = plane.fill(part);
                      return (
                        <path key={part.id} d={diamond(p.x, p.y, W - 8, H - 4)} fill={fill ?? 'transparent'} stroke={fill ?? 'var(--ct-border-2)'}
                          strokeDasharray={fill ? undefined : '3 3'} role="button" tabIndex={0} aria-label={plane.name + ' · ' + part.label}
                          onClick={() => open(part)} onKeyDown={(e) => { if (e.key === 'Enter') open(part); }}>
                          <title>{part.label + '\n' + part.path + ' · ' + part.start + '–' + part.end}</title>
                        </path>
                      );
                    })}
                  </g>
                ))}
              </svg>
            )}
          </div>
          <div className="bp-iso-right">
            <div className="bp-iso-title">층 <small>{planes.length}</small></div>
            <div className="bp-iso-list">
              {[...planes].reverse().map((plane) => (
                <div key={plane.name} className="bp-iso-item" data-active={!!axis && layer?.name === plane.name}>
                  <button disabled={!axis} onClick={() => pickLayer(plane.name)}>
                    <span>{plane.name}</span><small>{parts.filter((p) => plane.fill(p)).length}개</small>
                  </button>
                  {axis && <button className="bp-iso-icon" aria-label={plane.name + ' 층 삭제'} onClick={() => update(axis.layers.filter((l) => l.name !== plane.name))}>×</button>}
                </div>
              ))}
              {axis && (
                <form className="bp-iso-add" onSubmit={(e) => { e.preventDefault(); addLayer(); }}>
                  <input aria-label="새 층 이름" placeholder="새 층 (예. 기대 동작)" value={layerName} maxLength={60} onChange={(e) => nameLayer(e.target.value)} />
                  <button disabled={!layerName.trim()}>추가</button>
                </form>
              )}
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
