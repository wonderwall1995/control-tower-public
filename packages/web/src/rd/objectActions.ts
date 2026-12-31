import { createDocument, makeId, validateDocument } from '@wonderwall1995/control-tower-rd/core';
import type { DesignNode, PathData } from '@wonderwall1995/control-tower-rd/core';
export type Corner = 'nw' | 'ne' | 'sw' | 'se';
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round = (value: number) => Math.round(value * 100) / 100;
export function toggleSelection(ids: string[], id: string, additive: boolean): string[] {
    return additive ? ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id] : [id];
}
export function moveNodes(nodes: DesignNode[], ids: string[], dx: number, dy: number): DesignNode[] {
    const selected = nodes.filter(node => ids.includes(node.id));
    if (!selected.length)
        return nodes;
    const x = clamp(dx, Math.max(...selected.map(node => -10000 - node.x)), Math.min(...selected.map(node => 10000 - node.x)));
    const y = clamp(dy, Math.max(...selected.map(node => -10000 - node.y)), Math.min(...selected.map(node => 10000 - node.y)));
    return nodes.map(node => ids.includes(node.id) ? { ...node, x: round(node.x + x), y: round(node.y + y) } : node);
}
export function scalePath(path: PathData, scaleX: number, scaleY: number): PathData {
    return { closed: path.closed, points: path.points.map(item => ({ x: round(item.x * scaleX), y: round(item.y * scaleY), inX: round(item.inX * scaleX), inY: round(item.inY * scaleY), outX: round(item.outX * scaleX), outY: round(item.outY * scaleY) })) };
}
/** 속성 패널 변경을 적용한다. 경로의 너비·높이가 바뀌면 점도 같은 비율로 변환한다. */
export function patchNode(node: DesignNode, patch: Partial<DesignNode>): DesignNode {
    const next = { ...node, ...patch };
    if (node.path && !patch.path && (patch.width !== undefined || patch.height !== undefined) && next.width > 0 && next.height > 0 && Number.isFinite(next.width) && Number.isFinite(next.height))
        next.path = scalePath(node.path, next.width / node.width, next.height / node.height);
    return next;
}
export function resizeNode(node: DesignNode, corner: Corner, dx: number, dy: number, proportional: boolean): DesignNode {
    const angle = node.rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    const localX = cos * dx + sin * dy, localY = -sin * dx + cos * dy;
    const sx = corner.includes('e') ? 1 : -1, sy = corner.includes('s') ? 1 : -1;
    let width = clamp(node.width + sx * localX, 1, 8192), height = clamp(node.height + sy * localY, 1, 8192);
    if (proportional) {
        const scaleX = (node.width + sx * localX) / node.width, scaleY = (node.height + sy * localY) / node.height;
        const scale = clamp(Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY, Math.max(1 / node.width, 1 / node.height), Math.min(8192 / node.width, 8192 / node.height));
        width = node.width * scale;
        height = node.height * scale;
    }
    const anchorX = node.x + node.width / 2 - cos * sx * node.width / 2 + sin * sy * node.height / 2;
    const anchorY = node.y + node.height / 2 - sin * sx * node.width / 2 - cos * sy * node.height / 2;
    const resized = { ...node, width: round(width), height: round(height) };
    if (node.path)
        resized.path = scalePath(node.path, resized.width / node.width, resized.height / node.height);
    return { ...resized, x: round(clamp(anchorX + cos * sx * width / 2 - sin * sy * height / 2 - width / 2, -10000, 10000)), y: round(clamp(anchorY + sin * sx * width / 2 + cos * sy * height / 2 - height / 2, -10000, 10000)) };
}
export interface ObjectClipboard {
    format: 'rusty-design/nodes';
    version: 1;
    operation: 'copy' | 'cut';
    nodes: DesignNode[];
}
export const CLIPBOARD_MIME = 'application/x-rusty-design-nodes';
export function encodeObjects(nodes: DesignNode[], operation: 'copy' | 'cut'): string {
    return JSON.stringify({ format: 'rusty-design/nodes', version: 1, operation, nodes } satisfies ObjectClipboard);
}
export function decodeObjects(source: string): ObjectClipboard | null {
    if (new TextEncoder().encode(source).length > 5000000)
        throw new Error('객체 클립보드는 5MB 이하여야 합니다.');
    let value: unknown;
    try {
        value = JSON.parse(source) as unknown;
    }
    catch {
        return null;
    }
    if (!value || typeof value !== 'object' || !('format' in value) || value.format !== 'rusty-design/nodes')
        return null;
    const data = value as Record<string, unknown>;
    if (data.version !== 1 || !['copy', 'cut'].includes(String(data.operation)) || !Array.isArray(data.nodes) || !data.nodes.length)
        throw new Error('붙여넣을 객체 형식이 올바르지 않습니다.');
    // 소속 프레임은 붙여넣을 페이지에서 다시 정한다. 검증은 소속 없이 하고 형식이 맞는 frameId만 되살린다.
    const frames = (data.nodes as Record<string, unknown>[]).map(node => node && typeof node === 'object' && typeof node.frameId === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(node.frameId) ? node.frameId : undefined);
    const doc = createDocument();
    doc.pages[0]!.nodes = (data.nodes as DesignNode[]).map(node => { if (!node || typeof node !== 'object') return node; const { frameId: _frame, ...rest } = node; void _frame; return rest; });
    const nodes = validateDocument(doc).pages[0]!.nodes.map((node, index) => frames[index] ? { ...node, frameId: frames[index] } : node);
    return { format: 'rusty-design/nodes', version: 1, operation: data.operation as 'copy' | 'cut', nodes };
}
export function pasteNodes(nodes: DesignNode[], offset: number): DesignNode[] {
    const copies = structuredClone(nodes).map(node => ({ ...node, id: makeId() }));
    return moveNodes(copies, copies.map(node => node.id), offset, offset);
}
export function isTextTarget(target: EventTarget | null): boolean {
    return target instanceof Element && Boolean(target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'));
}
