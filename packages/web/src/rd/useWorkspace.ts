import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { WORKSPACE } from '@wonderwall1995/control-tower-rd/core';
import { boundView, viewFor, zoomAt } from './workspace.ts';
import type { Point, View } from './workspace.ts';
const world = { width: WORKSPACE.width, height: WORKSPACE.height };
const worldSize = () => world;
/** 페이지 작업공간의 카메라. focus는 페이지를 열 때 보여 줄 위치(첫 프레임). */
export function useWorkspace(page: { id: string; focus: Point }) {
    const viewport = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<View>({ zoom: 0.65, x: 48 - page.focus.x * 0.65, y: 48 - page.focus.y * 0.65 });
    const viewRef = useRef(view);
    const [gesture, setGesture] = useState<'pan' | null>(null);
    const pageRef = useRef(page);
    pageRef.current = page;
    const operation = useRef<{
        start: Point;
        base: View;
    } | null>(null);
    const updateView = (next: View) => { viewRef.current = next; setView(next); };
    const dimensions = () => ({ width: viewport.current?.clientWidth ?? 900, height: viewport.current?.clientHeight ?? 700 });
    const recenter = (target: Point = pageRef.current.focus) => { updateView(viewFor(target, viewRef.current.zoom, dimensions(), world)); };
    useEffect(() => {
        const container = viewport.current;
        if (!container)
            return;
        const observer = new ResizeObserver(() => {
            updateView(boundView(viewRef.current, { width: container.clientWidth, height: container.clientHeight }, worldSize()));
        });
        observer.observe(container);
        const wheel = (event: WheelEvent) => {
            if (event.deltaY === 0)
                return;
            event.preventDefault();
            if (operation.current)
                return;
            const rect = container.getBoundingClientRect();
            const current = viewRef.current;
            const target = (Math.round(current.zoom * 100) + (event.deltaY < 0 ? 5 : -5)) / 100;
            updateView(zoomAt(current, target, { x: event.clientX - rect.left, y: event.clientY - rect.top }, { width: container.clientWidth, height: container.clientHeight }, worldSize()));
        };
        container.addEventListener('wheel', wheel, { passive: false });
        return () => { observer.disconnect(); container.removeEventListener('wheel', wheel); };
    }, []);
    useEffect(() => { recenter(); }, [page.id]);
    const setZoom = (zoom: number) => { const size = dimensions(); updateView(zoomAt(viewRef.current, zoom, { x: size.width / 2, y: size.height / 2 }, size, worldSize())); };
    /** 화면 이동 시작. 왼쪽 버튼(빈 곳·Space 탐색) 또는 가운데 버튼(휠 클릭, 어디서든·어떤 도구든). */
    const begin = (event: ReactPointerEvent<HTMLDivElement>, forcePan = false) => {
        const middle = event.button === 1;
        if ((event.button !== 0 && !middle) || !(event.target instanceof Element) || operation.current)
            return;
        if (event.target.closest('input,textarea,select,[role="menu"],[data-quick-tools]'))
            return;
        if (!forcePan && !middle && event.target.closest('[data-node-id],[data-resize],[data-ui-id="rd.canvas.caption"]'))
            return;
        operation.current = { start: { x: event.clientX, y: event.clientY }, base: viewRef.current };
        setGesture('pan');
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
    };
    const move = (event: ReactPointerEvent<HTMLDivElement>) => {
        const op = operation.current;
        if (!op)
            return;
        const dx = event.clientX - op.start.x;
        const dy = event.clientY - op.start.y;
        updateView(boundView({ ...op.base, x: op.base.x + dx, y: op.base.y + dy }, dimensions(), world));
    };
    const end = () => { operation.current = null; setGesture(null); };
    const cancel = () => {
        const op = operation.current;
        if (op)
            updateView(op.base);
        end();
    };
    /** 화면 이동 중인지. 펜 초안처럼 다른 조작이 이어지는 중에도 휠 클릭 이동이 먼저 포인터를 받는다. */
    const panning = () => operation.current !== null;
    return { viewport, view, gesture, world, setZoom, recenter, begin, move, end, cancel, panning };
}
