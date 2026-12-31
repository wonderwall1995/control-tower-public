import { WORKSPACE } from '@wonderwall1995/control-tower-rd/core';
import type { DesignFrame, DesignNode, DesignPage } from '@wonderwall1995/control-tower-rd/core';
import type { Point } from './drawing.ts';
const round = (value: number): number => Math.round(value * 100) / 100;
/** 객체가 속한 프레임. 페이지 직속이거나 프레임이 없으면 undefined. */
export const frameOf = (page: DesignPage, node: DesignNode): DesignFrame | undefined => node.frameId === undefined ? undefined : page.frames.find(frame => frame.id === node.frameId);
/** 객체 좌표를 페이지(작업공간) 좌표로 바꾼다. */
export function absoluteNode(page: DesignPage, node: DesignNode): DesignNode {
    const frame = frameOf(page, node);
    return frame ? { ...node, x: round(node.x + frame.x), y: round(node.y + frame.y) } : node;
}
/** 점 아래 가장 위(나중) 프레임. */
export function frameAt(page: DesignPage, point: Point): DesignFrame | undefined {
    return [...page.frames].reverse().find(frame => point.x >= frame.x && point.x <= frame.x + frame.width && point.y >= frame.y && point.y <= frame.y + frame.height);
}
/** 페이지 좌표 객체를 frame 소속(프레임 기준 좌표)으로, frame이 없으면 페이지 직속으로 둔다. */
export function placeNode(node: DesignNode, frame: DesignFrame | undefined): DesignNode {
    const { frameId: _previous, ...rest } = node;
    void _previous;
    return frame ? { ...rest, x: round(node.x - frame.x), y: round(node.y - frame.y), frameId: frame.id } : rest;
}
/** 화면 위치를 유지한 채 소속만 바꾼다. */
export const reparentNode = (page: DesignPage, node: DesignNode, frame: DesignFrame | undefined): DesignNode => frame?.id === node.frameId ? node : placeNode(absoluteNode(page, node), frame);
/** 붙여넣은 객체의 소속: 이 페이지에 같은 프레임이 있으면 유지, 없으면 fallback 프레임(좌표는 그 프레임 기준으로 그대로). */
export function adoptNodes(page: DesignPage, nodes: DesignNode[], fallback: DesignFrame | undefined): DesignNode[] {
    return nodes.map(node => {
        if (node.frameId !== undefined && page.frames.some(frame => frame.id === node.frameId))
            return node;
        const { frameId: _previous, ...rest } = node;
        void _previous;
        return fallback ? { ...rest, frameId: fallback.id } : rest;
    });
}
/** 새 프레임 위치: 가장 오른쪽 프레임 옆(간격 80px), 자리가 없으면 가장 아래 프레임 밑, 그래도 없으면 작업공간 안으로 당긴다. */
export function nextFramePosition(page: DesignPage, width: number, height: number): Point {
    const fit = (point: Point): Point => ({ x: Math.max(0, Math.min(WORKSPACE.width - width, point.x)), y: Math.max(40, Math.min(WORKSPACE.height - height, point.y)) });
    if (!page.frames.length)
        return fit({ x: Math.round((WORKSPACE.width - width) / 2), y: Math.round((WORKSPACE.height - height) / 2) });
    const right = page.frames.reduce((best, frame) => frame.x + frame.width > best.x + best.width ? frame : best);
    if (right.x + right.width + 80 + width <= WORKSPACE.width)
        return fit({ x: right.x + right.width + 80, y: right.y });
    const bottom = page.frames.reduce((best, frame) => frame.y + frame.height > best.y + best.height ? frame : best);
    return fit({ x: bottom.x, y: bottom.y + bottom.height + 80 });
}
