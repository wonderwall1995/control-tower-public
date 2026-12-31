import { Fragment, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type { DesignNode, DesignPage } from '@wonderwall1995/control-tower-rd/core';
import { ui } from './ui.ts';

type Target = { kind: 'page' | 'frame' | 'node'; id: string; name: string };
interface SidebarProps {
    pages: DesignPage[];
    page: DesignPage;
    selection: string[];
    frameId: string | undefined;
    onAddPage: () => void;
    onSelectPage: (id: string) => void;
    onSelectFrame: (id: string) => void;
    onSelectNode: (id: string, additive: boolean) => void;
    onRename: (target: Target, name: string) => void;
    onDelete: (target: Target) => void;
}
function NameInput({ target, onFinish }: { target: Target; onFinish: (name?: string) => void }) {
    const [draft, setDraft] = useState(target.name);
    const input = useRef<HTMLInputElement>(null), finished = useRef(false);
    useEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select(); }, []);
    const finish = (cancel = false) => {
        if (finished.current) return;
        finished.current = true;
        onFinish(cancel ? undefined : draft.trim() || target.name);
    };
    return <input {...ui('rd.sidebar.rename', target.id)} ref={input} className="rd-sidebar-rename" aria-label={({ page: '페이지', frame: '프레임', node: '객체' }[target.kind]) + ' 이름 변경'} value={draft} maxLength={200} onChange={event => setDraft(event.target.value)} onBlur={() => finish()} onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Enter') { event.preventDefault(); finish(); }
        if (event.key === 'Escape') { event.preventDefault(); finish(true); }
    }}/>;
}
export function Sidebar({ pages, page, selection, frameId, onAddPage, onSelectPage, onSelectFrame, onSelectNode, onRename, onDelete }: SidebarProps) {
    const [menu, setMenu] = useState<{ target: Target; x: number; y: number } | null>(null);
    const [renaming, setRenaming] = useState<Target | null>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    useEffect(() => { setMenu(null); setRenaming(null); }, [page.id]);
    useEffect(() => {
        if (!menu) return;
        menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
        const close = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenu(null); };
        const dismiss = () => setMenu(null);
        document.addEventListener('pointerdown', close, true);
        window.addEventListener('resize', dismiss);
        window.addEventListener('blur', dismiss);
        return () => { document.removeEventListener('pointerdown', close, true); window.removeEventListener('resize', dismiss); window.removeEventListener('blur', dismiss); };
    }, [menu]);
    const open = (event: MouseEvent, target: Target) => {
        event.preventDefault(); event.stopPropagation();
        setMenu({ target, x: Math.max(4, Math.min(window.innerWidth - 152, event.clientX)), y: Math.max(4, Math.min(window.innerHeight - 88, event.clientY)) });
    };
    const edit = (target: Target) => <NameInput key={target.kind + target.id} target={target} onFinish={name => { if (name !== undefined && name !== target.name) onRename(target, name); setRenaming(null); }}/>;
    const layer = (node: DesignNode) => {
        const target: Target = { kind: 'node', id: node.id, name: node.name };
        return renaming?.id === node.id ? edit(renaming) : <button {...ui('rd.layers.item', node.id)} key={node.id} className={(selection.includes(node.id) ? 'active ' : '') + (node.frameId ? 'rd-layer-child' : '')} title={node.name} onClick={event => onSelectNode(node.id, event.ctrlKey || event.metaKey)} onDoubleClick={() => setRenaming(target)} onContextMenu={event => open(event, target)}><span>{node.kind === 'text' ? 'T' : node.kind === 'ellipse' ? '○' : node.kind === 'path' ? '∿' : '▢'}</span>{node.name}</button>;
    };
    const last = menu && ((menu.target.kind === 'page' && pages.length === 1) || (menu.target.kind === 'frame' && page.frames.length === 1));
    return <aside {...ui('rd.sidebar')} className="rd-sidebar" onScroll={() => setMenu(null)}>
        <div {...ui('rd.pages.heading')} className="rd-section-title">페이지 <button {...ui('rd.pages.add')} aria-label="페이지 추가" onClick={onAddPage}>＋</button></div>
        {pages.map((item, index) => {
            const target: Target = { kind: 'page', id: item.id, name: item.name };
            return renaming?.id === item.id ? edit(renaming) : <button {...ui('rd.pages.item', item.id)} key={item.id} className={'rd-page ' + (page.id === item.id ? 'active' : '')} title={item.name} onClick={() => onSelectPage(item.id)} onDoubleClick={() => setRenaming(target)} onContextMenu={event => open(event, target)}><span>{String(index + 1).padStart(2, '0')}</span>{item.name}</button>;
        })}
        <div {...ui('rd.layers.heading')} className="rd-section-title">레이어 <span>{page.nodes.length}</span></div>
        <div {...ui('rd.layers.list')} className="rd-layers">
            {[...page.nodes].reverse().filter(node => node.frameId === undefined).map(layer)}
            {[...page.frames].reverse().map(frame => {
                const target: Target = { kind: 'frame', id: frame.id, name: frame.name };
                return <Fragment key={frame.id}>{renaming?.id === frame.id ? edit(renaming) : <button {...ui('rd.layers.frame', frame.id)} className={'rd-layer-frame ' + (!selection.length && frameId === frame.id ? 'active' : '')} title={frame.name} onClick={() => onSelectFrame(frame.id)} onDoubleClick={() => setRenaming(target)} onContextMenu={event => open(event, target)}><span>#</span>{frame.name}</button>}{[...page.nodes].reverse().filter(node => node.frameId === frame.id).map(layer)}</Fragment>;
            })}
            {!page.nodes.length && <p {...ui('rd.layers.empty')} className="rd-empty">첫 요소를 추가해<br/>디자인을 시작하세요.</p>}
        </div>
        <div {...ui('rd.sidebar.description')} className="rd-sidebar-foot"/>
        {menu && <div {...ui('rd.sidebar.context-menu')} className="rd-context-menu rd-sidebar-menu" ref={menuRef} role="menu" aria-label="탐색 항목 메뉴" tabIndex={-1} style={{ left: menu.x, top: menu.y }} onContextMenu={event => event.preventDefault()} onKeyDown={event => {
            if (event.key === 'Escape' || event.key === 'Tab') { event.stopPropagation(); setMenu(null); }
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault(); event.stopPropagation();
                const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
                const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
                buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
            }
        }}>
            {menu.target.kind !== 'node' && <button {...ui('rd.sidebar.context-rename')} role="menuitem" onClick={() => { setRenaming(menu.target); setMenu(null); }}>이름변경</button>}
            <button {...ui('rd.sidebar.context-delete')} role="menuitem" disabled={Boolean(last)} title={last ? '마지막 페이지·프레임은 유지해야 합니다.' : undefined} onClick={() => { onDelete(menu.target); setMenu(null); }}>삭제</button>
        </div>}
    </aside>;
}
