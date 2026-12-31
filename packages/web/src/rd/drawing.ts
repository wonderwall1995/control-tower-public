import { createNode, createPathNode, nodeBounds, PATH_POINT_LIMIT } from '@wonderwall1995/control-tower-rd/core';
import type { DesignNode, PathPoint } from '@wonderwall1995/control-tower-rd/core';
export interface Point {
    x: number;
    y: number;
}
const anchor = (x: number, y: number): PathPoint => ({ x, y, inX: x, inY: y, outX: x, outY: y });
/** Shift를 누르면 시작점 기준 45° 단위 방향으로 고정한다. 포인터를 그 방향에 투영해 수평·수직 끝 좌표가 유지된다. */
export function snapAngle(from: Point, to: Point): Point {
    const dx = to.x - from.x, dy = to.y - from.y, angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const length = dx * Math.cos(angle) + dy * Math.sin(angle);
    return { x: Math.round((from.x + Math.cos(angle) * length) * 100) / 100, y: Math.round((from.y + Math.sin(angle) * length) * 100) / 100 };
}
function segmentDistance(point: Point, from: Point, to: Point): number {
    const dx = to.x - from.x, dy = to.y - from.y, length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length)) : 0;
    return Math.hypot(point.x - (from.x + t * dx), point.y - (from.y + t * dy));
}
/** Ramer-Douglas-Peucker 단순화. 양 끝점은 항상 남는다. */
export function simplify(points: Point[], tolerance: number): Point[] {
    if (points.length <= 2)
        return points;
    const keep = new Array<boolean>(points.length).fill(false);
    keep[0] = keep[points.length - 1] = true;
    const stack: [number, number][] = [[0, points.length - 1]];
    while (stack.length) {
        const [start, end] = stack.pop()!;
        let index = -1, distance = tolerance;
        for (let at = start + 1; at < end; at++) {
            const value = segmentDistance(points[at]!, points[start]!, points[end]!);
            if (value > distance) { distance = value; index = at; }
        }
        if (index >= 0) { keep[index] = true; stack.push([start, index], [index, end]); }
    }
    return points.filter((_, index) => keep[index]);
}
/** Catmull-Rom을 3차 베지어 핸들로 바꿔 꺾인 점들을 매끄럽게 잇는다. */
export function smoothPoints(points: Point[]): PathPoint[] {
    return points.map((point, index) => {
        const previous = points[index - 1] ?? point, next = points[index + 1] ?? point;
        const tx = (next.x - previous.x) / 6, ty = (next.y - previous.y) / 6;
        return { x: point.x, y: point.y, inX: point.x - tx, inY: point.y - ty, outX: point.x + tx, outY: point.y + ty };
    });
}
export type FreehandKind = 'pencil' | 'brush';
export const FREEHAND_STYLE: Record<FreehandKind, { name: string; strokeWidth: number }> = { pencil: { name: '연필', strokeWidth: 2 }, brush: { name: '브러시', strokeWidth: 12 } };
/** 드래그 궤적을 단순화·매끄럽게 해 열린 경로 객체로 만든다. 서로 다른 점이 2개 미만이면 null. */
export function createFreehandNode(trail: Point[], kind: FreehandKind, straight = false): DesignNode | null {
    const distinct = trail.filter((point, index) => index === 0 || point.x !== trail[index - 1]!.x || point.y !== trail[index - 1]!.y);
    if (distinct.length < 2)
        return null;
    let points = straight ? [distinct[0]!, distinct.at(-1)!] : simplify(distinct, 1);
    for (let tolerance = 2; points.length > PATH_POINT_LIMIT; tolerance *= 2)
        points = simplify(distinct, tolerance);
    const node = createPathNode(straight ? points.map(point => anchor(point.x, point.y)) : smoothPoints(points), false);
    return { ...node, name: FREEHAND_STYLE[kind].name, stroke: '#252932', strokeWidth: FREEHAND_STYLE[kind].strokeWidth };
}
/** 선 도구: 시작점과 끝점을 잇는 열린 경로. */
export function createLineNode(from: Point, to: Point): DesignNode {
    return { ...createPathNode([anchor(from.x, from.y), anchor(to.x, to.y)], false), name: '선', stroke: '#252932', strokeWidth: 2 };
}
/** 기타 도형 애드온. 상자 크기를 받아 객체 로컬 좌표의 닫힌 경로 점을 만든다. */
export interface ShapeAddon {
    id: string;
    label: string;
    /** 24×24 아이콘의 SVG path d */
    icon: string;
    points: (width: number, height: number) => PathPoint[];
}
const polygon = (sides: number, inner?: number) => (width: number, height: number): PathPoint[] => {
    const count = inner ? sides * 2 : sides;
    return Array.from({ length: count }, (_, index) => {
        const angle = -Math.PI / 2 + index * 2 * Math.PI / count, radius = inner && index % 2 ? inner : 1;
        return anchor(Math.round((width / 2 + Math.cos(angle) * radius * width / 2) * 100) / 100, Math.round((height / 2 + Math.sin(angle) * radius * height / 2) * 100) / 100);
    });
};
export const SHAPE_ADDONS: ShapeAddon[] = [
    { id: 'triangle', label: '삼각형', icon: 'M12 4l8 16H4z', points: (width, height) => [anchor(width / 2, 0), anchor(width, height), anchor(0, height)] },
    { id: 'diamond', label: '마름모', icon: 'M12 3l8 9-8 9-8-9z', points: (width, height) => [anchor(width / 2, 0), anchor(width, height / 2), anchor(width / 2, height), anchor(0, height / 2)] },
    { id: 'hexagon', label: '육각형', icon: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z', points: polygon(6) },
    { id: 'star', label: '별', icon: 'M12 3l2.6 5.9 6.4.6-4.8 4.3 1.4 6.3L12 16.8 6.4 20.1l1.4-6.3L3 9.5l6.4-.6z', points: polygon(5, 0.45) },
    { id: 'arrow', label: '화살표', icon: 'M3 9h11V5l7 7-7 7v-4H3z', points: (width, height) => [anchor(0, height * 0.3), anchor(width * 0.6, height * 0.3), anchor(width * 0.6, 0), anchor(width, height / 2), anchor(width * 0.6, height), anchor(width * 0.6, height * 0.7), anchor(0, height * 0.7)] },
];
/** 애드온 도형 객체. 상자는 지정 크기 그대로이며 점은 그 안에 놓인다. */
export function createAddonNode(addon: ShapeAddon, x: number, y: number, width: number, height: number): DesignNode {
    const node = createNode('path');
    return { ...node, name: addon.label, x, y, width, height, strokeWidth: 0, path: { closed: true, points: addon.points(width, height) } };
}
export { nodeBounds };
/** 범위 사각형과 겹치는 객체 ID. 겹치기만 해도 선택한다. */
export function marqueeSelection(nodes: DesignNode[], from: Point, to: Point): string[] {
    const left = Math.min(from.x, to.x), right = Math.max(from.x, to.x), top = Math.min(from.y, to.y), bottom = Math.max(from.y, to.y);
    return nodes.filter(node => { const box = nodeBounds(node); return box.left <= right && box.right >= left && box.top <= bottom && box.bottom >= top; }).map(node => node.id);
}
