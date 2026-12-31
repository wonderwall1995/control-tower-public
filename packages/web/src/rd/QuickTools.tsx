import { useEffect, useRef, useState } from 'react';
import { ui } from './ui.ts';
import type { ShapeAddon } from './drawing.ts';
export type EditorTool = 'hand' | 'select' | 'pencil' | 'brush' | 'line' | 'rectangle' | 'ellipse' | 'text' | 'pen' | `addon:${string}`;
/** 기본 도구. 빈 곳은 화면 탐색, 객체는 선택·이동한다. */
export const DEFAULT_TOOL: EditorTool = 'hand';
export const isShapeTool = (tool: EditorTool): boolean => tool === 'line' || tool === 'rectangle' || tool === 'ellipse' || tool.startsWith('addon:');
const ICONS = {
    hand: 'M8 12V6a1.5 1.5 0 013 0v5-7a1.5 1.5 0 013 0v7-5a1.5 1.5 0 013 0v6-3a1.5 1.5 0 013 0v6c0 5-3 7-7 7-3 0-5-2-7-5l-3-4c-1-2 1-3 2-2l3 2z',
    select: 'M5 3l14 9-7 1-3 7z',
    pencil: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4',
    brush: 'M20 3c-3 2-7 6-9 9l2 2c3-2 7-6 9-9zM10 14c-3 0-5 2-5 4 0 1-1 2-2 2 3 1 8 1 9-4z',
    line: 'M5 19L19 5',
    rectangle: 'M4 5h16v14H4z',
    ellipse: 'M20 12a8 8 0 11-16 0 8 8 0 0116 0',
    text: 'M4 7V4h16v3M12 4v16M8 20h8',
    pen: 'M12 3l6 9-6 9-6-9zM12 3v8M12 13a1.5 1.5 0 100 .01',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    undo: 'M9 5L4 10l5 5M4 10h10a6 6 0 016 6v3',
    redo: 'M15 5l5 5-5 5M20 10H10a6 6 0 00-6 6v3',
};
type Simple = 'hand' | 'select' | 'pencil' | 'brush' | 'text' | 'pen';
const LEADING: { id: Simple; label: string }[] = [
    { id: 'hand', label: '손 · 기본 (H · Space)' },
    { id: 'select', label: '커서 · 범위 선택 (V)' },
    { id: 'pencil', label: '연필 (Shift+P)' },
    { id: 'brush', label: '브러시 (B)' },
];
const TRAILING: { id: Simple; label: string }[] = [
    { id: 'text', label: '텍스트 도구 (T)' },
    { id: 'pen', label: '펜 도구 (P)' },
];
const SHAPES = [
    { id: 'line', label: '선 (L)' },
    { id: 'rectangle', label: '사각형 (R)' },
    { id: 'ellipse', label: '원 (O)' },
] as const;
const Icon = ({ d }: { d: string }) => <svg aria-hidden="true" viewBox="0 0 24 24"><path d={d}/></svg>;
/** 사각형·삼각형·원을 희미하게 겹친 도형 묶음 아이콘. */
const ShapesIcon = () => <svg aria-hidden="true" viewBox="0 0 24 24" className="rd-shapes-icon"><path d="M3 10h10v10H3z"/><path d="M21 15a6 6 0 11-12 0 6 6 0 0112 0"/><path d="M12 2l6 10H6z"/></svg>;
export function QuickTools({ tool, notice, addons, onTool, canUndo, canRedo, onUndo, onRedo }: { tool: EditorTool; notice: string; addons: ShapeAddon[]; onTool: (tool: EditorTool) => void; canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void }) {
    const [menu, setMenu] = useState(false), [more, setMore] = useState(false);
    const group = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (!menu)
            return;
        const close = (event: PointerEvent) => { if (!group.current?.contains(event.target as Node)) { setMenu(false); setMore(false); } };
        document.addEventListener('pointerdown', close, true);
        return () => document.removeEventListener('pointerdown', close, true);
    }, [menu]);
    const choose = (next: EditorTool) => { setMenu(false); setMore(false); onTool(next); };
    const simple = (item: { id: Simple; label: string }) => <button key={item.id} {...ui(`rd.tools.${item.id}`)} title={item.label} aria-label={item.label} aria-pressed={tool === item.id} onClick={() => choose(item.id)}><Icon d={ICONS[item.id]}/></button>;
    return <>
        {notice && <p {...ui('rd.quick-tools.notice')} role="status" className="rd-tool-notice">{notice}</p>}
        <aside {...ui('rd.status')} data-quick-tools="true" className="rd-quick-tools" role="toolbar" aria-label="편집 도구" aria-orientation="horizontal" onPointerDown={event => event.stopPropagation()}>
            {LEADING.map(simple)}
            <span ref={group} className="rd-shapes-group" onKeyDown={event => { if (menu && event.key === 'Escape') { event.stopPropagation(); setMenu(false); setMore(false); } }}>
                <button {...ui('rd.tools.shapes')} title="도형 (L · R · O)" aria-label="도형 (L · R · O)" aria-expanded={menu} aria-pressed={isShapeTool(tool)} onClick={() => { setMenu(value => !value); setMore(false); }}><ShapesIcon/></button>
                {menu && <div {...ui('rd.tools.shapes.menu')} className="rd-shapes-bar" role="toolbar" aria-label="도형" aria-orientation="horizontal">
                    {SHAPES.map(item => <button key={item.id} {...ui(`rd.tools.${item.id}`)} title={item.label} aria-label={item.label} aria-pressed={tool === item.id} onClick={() => choose(item.id)}><Icon d={ICONS[item.id]}/></button>)}
                    {addons.length > 0 && <button {...ui('rd.tools.addons')} title="기타 도형" aria-label="기타 도형" aria-expanded={more} className={more ? 'is-open' : ''} onClick={() => setMore(value => !value)}><Icon d={ICONS.more}/></button>}
                    {more && addons.map(addon => <button key={addon.id} {...ui('rd.tools.addon', addon.id)} className="rd-shape-addon" title={addon.label} aria-label={addon.label} aria-pressed={tool === 'addon:' + addon.id} onClick={() => choose(`addon:${addon.id}`)}><Icon d={addon.icon}/></button>)}
                </div>}
            </span>
            {TRAILING.map(simple)}
            <span className="rd-history-actions" role="group" aria-label="편집 이력">
                <button {...ui('rd.toolbar.undo')} title="실행 취소 (Ctrl/Cmd+Z)" aria-label="실행 취소" disabled={!canUndo} onClick={() => { setMenu(false); setMore(false); onUndo(); }}><Icon d={ICONS.undo}/></button>
                <button {...ui('rd.toolbar.redo')} title="다시 실행 (Ctrl/Cmd+Shift+Z)" aria-label="다시 실행" disabled={!canRedo} onClick={() => { setMenu(false); setMore(false); onRedo(); }}><Icon d={ICONS.redo}/></button>
            </span>
        </aside>
    </>;
}
