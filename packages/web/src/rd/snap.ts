/** 스마트 가이드: 다른 객체·프레임의 가장자리·가운데 정렬과 같은 간격 배치. 모든 값은 페이지 좌표(px). */
export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}
export type Axis = 'x' | 'y';
/** align: axis 방향 위치 at의 직선(from~to는 반대 축 범위). gap: axis 방향 from~to 간격, at은 반대 축 위치. */
export type Guide = { type: 'align'; axis: Axis; at: number; from: number; to: number } | { type: 'gap'; axis: Axis; at: number; from: number; to: number; size: number };
export interface Snap {
    dx: number;
    dy: number;
    guides: Guide[];
}
const EPSILON = 0.01;
const round = (value: number): number => Math.round(value * 100) / 100;
const start = (box: Box, axis: Axis) => axis === 'x' ? box.left : box.top;
const end = (box: Box, axis: Axis) => axis === 'x' ? box.right : box.bottom;
const other = (axis: Axis): Axis => axis === 'x' ? 'y' : 'x';
const lines = (box: Box, axis: Axis): number[] => [start(box, axis), (start(box, axis) + end(box, axis)) / 2, end(box, axis)];
const shift = (box: Box, dx: number, dy: number): Box => ({ left: box.left + dx, top: box.top + dy, right: box.right + dx, bottom: box.bottom + dy });
/** 반대 축 범위가 겹치는지(같은 줄에 있는지). */
const sameRow = (a: Box, b: Box, axis: Axis): boolean => start(a, other(axis)) < end(b, other(axis)) && start(b, other(axis)) < end(a, other(axis));
export const unionBox = (boxes: Box[]): Box => ({ left: Math.min(...boxes.map(box => box.left)), top: Math.min(...boxes.map(box => box.top)), right: Math.max(...boxes.map(box => box.right)), bottom: Math.max(...boxes.map(box => box.bottom)) });
/** 같은 줄 대상 중 서로 이웃한 쌍(A 끝 → B 시작)과 그 간격. */
function neighbourGaps(row: Box[], axis: Axis): { a: Box; b: Box; gap: number }[] {
    const result: { a: Box; b: Box; gap: number }[] = [];
    for (const a of row) {
        let next: Box | undefined;
        for (const b of row)
            if (b !== a && start(b, axis) >= end(a, axis) - EPSILON && sameRow(a, b, axis) && (!next || start(b, axis) < start(next, axis)))
                next = b;
        if (next && start(next, axis) - end(a, axis) > EPSILON)
            result.push({ a, b: next, gap: start(next, axis) - end(a, axis) });
    }
    return result;
}
/** 움직이는 상자 양옆에서 가장 가까운 같은 줄 대상. */
function sides(moving: Box, row: Box[], axis: Axis): { before?: Box; after?: Box } {
    const middle = (start(moving, axis) + end(moving, axis)) / 2;
    let before: Box | undefined, after: Box | undefined;
    for (const box of row) {
        if (end(box, axis) <= middle && (!before || end(box, axis) > end(before, axis)))
            before = box;
        if (start(box, axis) >= middle && (!after || start(box, axis) < start(after, axis)))
            after = box;
    }
    return { ...(before ? { before } : {}), ...(after ? { after } : {}) };
}
/** 한 축의 맞춤 이동량. threshold 안의 후보 중 가장 가까운 것, 없으면 0. */
function snapAxis(moving: Box, targets: Box[], axis: Axis, threshold: number, spacing: boolean): number {
    let best = threshold + EPSILON, offset = 0;
    const consider = (value: number) => { if (Math.abs(value) < best) { best = Math.abs(value); offset = value; } };
    for (const target of targets)
        for (const from of lines(moving, axis))
            for (const to of lines(target, axis))
                consider(to - from);
    if (spacing) {
        const row = targets.filter(target => sameRow(moving, target, axis)), size = end(moving, axis) - start(moving, axis);
        const { before, after } = sides(moving, row, axis);
        if (before && after && start(after, axis) - end(before, axis) >= size)
            consider((end(before, axis) + start(after, axis) - size) / 2 - start(moving, axis));
        for (const { gap } of neighbourGaps(row, axis)) {
            if (before) consider(end(before, axis) + gap - start(moving, axis));
            if (after) consider(start(after, axis) - gap - end(moving, axis));
        }
    }
    return offset;
}
/** 최종 위치에서 맞아떨어진 정렬선과 같은 간격 표시. */
export function guidesFor(moving: Box, targets: Box[], spacing = true): Guide[] {
    const guides = new Map<string, Guide>();
    for (const axis of ['x', 'y'] as const) {
        const span = other(axis);
        for (const target of targets)
            for (const at of lines(moving, axis))
                if (lines(target, axis).some(value => Math.abs(value - at) < EPSILON)) {
                    const key = axis + ':' + round(at), from = Math.min(start(moving, span), start(target, span)), to = Math.max(end(moving, span), end(target, span));
                    const existing = guides.get(key);
                    guides.set(key, existing?.type === 'align' ? { ...existing, from: Math.min(existing.from, from), to: Math.max(existing.to, to) } : { type: 'align', axis, at: round(at), from, to });
                }
        if (!spacing)
            continue;
        const row = targets.filter(target => sameRow(moving, target, axis)), { before, after } = sides(moving, row, axis);
        const pairs = neighbourGaps(row, axis);
        const gapGuide = (a: Box, b: Box): Guide => {
            const low = Math.max(start(a, span), start(b, span)), high = Math.min(end(a, span), end(b, span));
            return { type: 'gap', axis, from: end(a, axis), to: start(b, axis), at: round((low + high) / 2), size: round(start(b, axis) - end(a, axis)) };
        };
        const show = (a: Box, b: Box, gap: number) => {
            const matches = pairs.filter(pair => Math.abs(pair.gap - gap) < EPSILON);
            const opposite = a === moving ? before && end(before, axis) <= start(moving, axis) ? start(moving, axis) - end(before, axis) : NaN : after && start(after, axis) >= end(moving, axis) ? start(after, axis) - end(moving, axis) : NaN;
            if (!matches.length && !(Math.abs(opposite - gap) < EPSILON))
                return;
            guides.set('gap:' + axis + ':' + round(end(a, axis)), gapGuide(a, b));
            for (const pair of matches)
                guides.set('gap:' + axis + ':' + round(end(pair.a, axis)), gapGuide(pair.a, pair.b));
        };
        if (before && end(before, axis) <= start(moving, axis) + EPSILON && start(moving, axis) - end(before, axis) > EPSILON)
            show(before, moving, start(moving, axis) - end(before, axis));
        if (after && start(after, axis) >= end(moving, axis) - EPSILON && start(after, axis) - end(moving, axis) > EPSILON)
            show(moving, after, start(after, axis) - end(moving, axis));
    }
    return [...guides.values()];
}
/** 상자를 (dx, dy)만큼 옮길 때의 맞춤. threshold는 페이지 px(화면 6px를 줌으로 나눈 값). */
export function snapMove(moving: Box, targets: Box[], dx: number, dy: number, threshold: number): Snap {
    const moved = shift(moving, dx, dy);
    const sx = snapAxis(moved, targets, 'x', threshold, true), sy = snapAxis(moved, targets, 'y', threshold, true);
    return { dx: round(dx + sx), dy: round(dy + sy), guides: guidesFor(shift(moved, sx, sy), targets) };
}
/** 모서리 크기 조절: 움직이는 두 변만 다른 상자의 정렬선에 붙인다. */
export function snapResize(box: Box, corner: string, dx: number, dy: number, targets: Box[], threshold: number): Snap {
    const edge = (value: number, axis: Axis) => {
        let best = threshold + EPSILON, offset = 0;
        for (const target of targets)
            for (const line of lines(target, axis))
                if (Math.abs(line - value) < best) { best = Math.abs(line - value); offset = line - value; }
        return offset;
    };
    const east = corner.includes('e'), south = corner.includes('s');
    const sx = edge((east ? box.right : box.left) + dx, 'x'), sy = edge((south ? box.bottom : box.top) + dy, 'y');
    const fx = dx + sx, fy = dy + sy;
    const resized = { left: east ? box.left : box.left + fx, right: east ? box.right + fx : box.right, top: south ? box.top : box.top + fy, bottom: south ? box.bottom + fy : box.bottom };
    return { dx: round(fx), dy: round(fy), guides: guidesFor(resized, targets, false) };
}
