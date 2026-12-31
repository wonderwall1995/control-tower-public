import type { DesignNode, DesignPage } from '@wonderwall1995/control-tower-rd/core';
import { absoluteNode, frameOf } from './frames.ts';
import type { Point } from './drawing.ts';
/** 객체 윤곽 주변을 잡을 수 있는 화면 거리(px). 줌과 무관하게 같은 손맛을 준다. */
export const HIT_TOLERANCE = 6;
/** 그려지는 순서(아래→위): 프레임 순서대로 각 프레임 소속 객체, 마지막에 페이지 직속 객체. */
export function paintOrder(page: DesignPage): DesignNode[] {
    return [...page.frames.flatMap(frame => page.nodes.filter(node => node.frameId === frame.id)), ...page.nodes.filter(node => frameOf(page, node) === undefined)];
}
/** 페이지 좌표 점을 객체 로컬 좌표(회전 전)로 바꾼다. node는 페이지 좌표. */
function toLocal(node: DesignNode, point: Point): Point {
    const angle = -node.rotation * Math.PI / 180, cx = node.width / 2, cy = node.height / 2;
    const dx = point.x - node.x - cx, dy = point.y - node.y - cy;
    return { x: cx + dx * Math.cos(angle) - dy * Math.sin(angle), y: cy + dx * Math.sin(angle) + dy * Math.cos(angle) };
}
/** 객체 영역 또는 윤곽 tolerance(페이지 px) 안에 점이 있는지. node는 페이지 좌표.
 * 경로(선·연필·브러시·펜·애드온)는 획이 아니라 그려진 전체 범위(객체 상자)로 집는다. 획 사이 빈 곳도 그 객체다. */
export function hitsNode(node: DesignNode, point: Point, tolerance: number): boolean {
    const local = toLocal(node, point), band = tolerance + node.strokeWidth / 2;
    if (node.kind === 'ellipse') {
        const rx = node.width / 2 + band, ry = node.height / 2 + band;
        return ((local.x - node.width / 2) / rx) ** 2 + ((local.y - node.height / 2) / ry) ** 2 <= 1;
    }
    return local.x >= -band && local.x <= node.width + band && local.y >= -band && local.y <= node.height + band;
}
/** 점에 닿는 객체(아래→위 순서). '내용 자르기' 프레임의 밖 부분은 닿지 않는다. */
export function hitNodes(page: DesignPage, point: Point, tolerance: number): DesignNode[] {
    return paintOrder(page).filter(node => {
        const frame = frameOf(page, node);
        if (frame?.clip && (point.x < frame.x || point.x > frame.x + frame.width || point.y < frame.y || point.y > frame.y + frame.height))
            return false;
        return hitsNode(absoluteNode(page, node), point, tolerance);
    });
}
/** Ctrl+클릭으로 집을 객체: 가장 아래부터, 이미 그것만 선택돼 있으면 한 단계 위(맨 위 다음은 다시 맨 아래). */
export function deepPick(hits: DesignNode[], selection: string[]): DesignNode | undefined {
    if (!hits.length)
        return undefined;
    const current = selection.length === 1 ? hits.findIndex(node => node.id === selection[0]) : -1;
    return hits[(current + 1) % hits.length];
}
