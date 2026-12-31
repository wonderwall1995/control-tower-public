import { useEffect, useRef, useState } from 'react';
import type { DesignFrame } from '@wonderwall1995/control-tower-rd/core';
import { ui } from './ui.ts';
/** 프레임 위 이름표. 드래그=프레임 이동(편집기가 처리), 더블 클릭·F2=이름 변경. */
export function FrameCaption({ frame, active, moving, shown, maxWidth, onRename, onFinish }: {
    frame: DesignFrame;
    /** 포인터가 프레임 좌측 상단 근처에 있을 때. 이동·이름 편집 중에는 이와 무관하게 보인다. */
    shown: boolean;
    /** 화면 px. 이웃 프레임 이름표와 겹치지 않게 프레임 화면 너비로 제한한다. */
    maxWidth: number;
    active: boolean;
    moving: boolean;
    onRename: (name: string) => boolean;
    onFinish: () => void;
}) {
    const [editing, setEditing] = useState(false), [draft, setDraft] = useState(frame.name);
    const input = useRef<HTMLInputElement>(null);
    const cancelled = useRef(false);
    useEffect(() => { if (!editing) setDraft(frame.name); }, [frame.name, editing]);
    useEffect(() => { if (editing) { input.current?.focus(); input.current?.select(); } }, [editing]);
    const finish = (): boolean => {
        if (cancelled.current) { cancelled.current = false; return true; }
        const name = draft.trim();
        if (!name) { setDraft(frame.name); setEditing(false); return true; }
        if (onRename(name)) { setEditing(false); return true; }
        return false;
    };
    return <div {...ui('rd.canvas.caption', frame.id)} className={'rd-canvas-caption ' + (shown || moving || editing ? 'is-visible ' : '') + (editing ? 'is-editing ' : '') + (active ? 'is-active' : '')} role="button" tabIndex={0} aria-label={'프레임 ' + frame.name + ' 이동'} data-frame-id={frame.id} data-page-editing={editing} style={editing ? undefined : { maxWidth: Math.max(28, maxWidth) }} title="드래그하여 이동 · 클릭하여 선택 · 더블 클릭하여 이름 변경" onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); cancelled.current = false; setDraft(frame.name); setEditing(true); }} onKeyDown={event => { if (!editing && event.key === 'F2') { event.preventDefault(); event.stopPropagation(); setEditing(true); } }}>
        <span className="rd-page-grip" aria-hidden="true">⠿</span>
        {editing ? <input {...ui('rd.canvas.rename', frame.id)} ref={input} className="rd-page-name-input" aria-label="프레임 이름 직접 편집" maxLength={200} value={draft} style={{ width: Math.min(280, Math.max(120, draft.length * 8 + 20)) }} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onChange={event => setDraft(event.target.value)} onBlur={() => { finish(); }} onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') { event.preventDefault(); if (finish()) requestAnimationFrame(onFinish); }
            else if (event.key === 'Escape') { event.preventDefault(); cancelled.current = true; setDraft(frame.name); setEditing(false); requestAnimationFrame(onFinish); }
        }}/> : <span>{frame.name}</span>}
        <span>{frame.width} × {frame.height}</span><small>{editing ? '이름 편집' : moving ? '이동 중' : '프레임'}</small>
    </div>;
}
