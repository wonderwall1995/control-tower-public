export interface Shadow {
    enabled: boolean;
    x: number;
    y: number;
    blur: number;
    color: string;
    opacity: number;
}
export interface PathPoint {
    x: number;
    y: number;
    inX: number;
    inY: number;
    outX: number;
    outY: number;
}
export interface PathData {
    closed: boolean;
    points: PathPoint[];
}
export const PATH_POINT_LIMIT = 1000;
export interface DesignNode {
    id: string;
    kind: 'rectangle' | 'ellipse' | 'text' | 'path';
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
    fill: string;
    stroke: string;
    strokeWidth: number;
    radius: number;
    opacity: number;
    text: string;
    fontFamily: string;
    fontSize: number;
    fontWeight: number;
    lineHeight: number;
    letterSpacing: number;
    shadow: Shadow;
    notes: string;
    /** kind가 'path'일 때만 있다. 좌표는 객체 왼쪽 위 기준 로컬 px다. */
    path?: PathData;
    /** 소속 프레임. 없으면 페이지 직속이다. */
    frameId?: string;
}
/** 페이지 = 제한된 캔버스 작업공간. 프레임과 페이지 직속 객체가 이 좌표계(px)에 놓인다. */
export const WORKSPACE = { width: 7200, height: 5400 } as const;
export const FRAME_LIMIT = 50;
/** 프레임 = 흰 백지이자 출력 단위. 소속 객체는 프레임 왼쪽 위 기준 좌표를 쓰고, clip이면 경계에서 잘린다. */
export interface DesignFrame {
    id: string;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    background: string;
    notes: string;
    clip: boolean;
}
export interface DesignPage {
    id: string;
    name: string;
    notes: string;
    frames: DesignFrame[];
    /** 레이어 순서. frameId가 있으면 그 프레임 소속(프레임 기준 좌표), 없으면 페이지 직속(페이지 좌표). */
    nodes: DesignNode[];
}
export interface DesignDocument {
    version: 2;
    title: string;
    guidelines: string;
    tokens: {
        colors: {
            name: string;
            value: string;
        }[];
        spacing: number[];
        radii: number[];
    };
    pages: DesignPage[];
}
export const makeId = (): string => 'n-' + crypto.randomUUID();
export function createFrame(name = '프레임 1', width = 1280, height = 800): DesignFrame {
    return { id: makeId(), name, x: Math.round((WORKSPACE.width - width) / 2), y: Math.round((WORKSPACE.height - height) / 2), width, height, background: '#ffffff', notes: '', clip: true };
}
export function createPage(): DesignPage { return { id: makeId(), name: '새 페이지', notes: '', frames: [createFrame()], nodes: [] }; }
export function createDocument(): DesignDocument {
    return { version: 2, title: '새 디자인', guidelines: '', tokens: { colors: [{ name: 'Primary', value: '#d65a31' }, { name: 'Ink', value: '#252932' }], spacing: [4, 8, 16, 24, 32], radii: [0, 8, 16] }, pages: [{ ...createPage(), name: '페이지 1' }] };
}
const point = (x: number, y: number): PathPoint => ({ x, y, inX: x, inY: y, outX: x, outY: y });
export function createNode(kind: DesignNode['kind']): DesignNode {
    const node: DesignNode = { id: makeId(), kind, name: kind === 'text' ? '텍스트' : kind === 'ellipse' ? '타원' : kind === 'path' ? '경로' : '사각형', x: 80, y: 80,
        width: kind === 'text' ? 320 : 200, height: kind === 'text' ? 80 : 140, rotation: 0, fill: kind === 'text' ? '#252932' : '#d65a31', stroke: '#252932', strokeWidth: kind === 'path' ? 2 : 0,
        radius: 0, opacity: 1, text: '디자인의 의도를 담으세요', fontFamily: 'sans-serif', fontSize: 28, fontWeight: 500, lineHeight: 1.4, letterSpacing: 0,
        shadow: { enabled: false, x: 0, y: 4, blur: 12, color: '#000000', opacity: 0.2 }, notes: '' };
    if (kind === 'path')
        node.path = { closed: false, points: [point(0, 140), point(200, 0)] };
    return node;
}
const fixed = (value: number): number => Math.round(value * 100) / 100;
/** 3차 베지어 한 축의 극값 후보(양 끝 포함). */
function cubicExtrema(p0: number, p1: number, p2: number, p3: number): number[] {
    const a = -p0 + 3 * p1 - 3 * p2 + p3, b = 2 * (p0 - 2 * p1 + p2), c = p1 - p0;
    const roots = Math.abs(a) < 1e-9 ? (Math.abs(b) < 1e-9 ? [] : [-c / b]) : (() => { const d = b * b - 4 * a * c; return d < 0 ? [] : [(-b + Math.sqrt(d)) / (2 * a), (-b - Math.sqrt(d)) / (2 * a)]; })();
    const at = (t: number) => (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3;
    return [p0, p3, ...roots.filter(t => t > 0 && t < 1).map(at)];
}
/** 실제 곡선을 감싸는 상자. 핸들은 곡선이 지나지 않으면 포함하지 않는다. */
export function pathBounds(points: PathPoint[], closed: boolean): { minX: number; minY: number; maxX: number; maxY: number } {
    const xs: number[] = [], ys: number[] = [];
    const segments = points.slice(1).map((to, index) => [points[index]!, to] as const);
    if (closed && points.length > 1)
        segments.push([points.at(-1)!, points[0]!]);
    for (const [from, to] of segments) {
        xs.push(...cubicExtrema(from.x, from.outX, to.inX, to.x));
        ys.push(...cubicExtrema(from.y, from.outY, to.inY, to.y));
    }
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}
/** 페이지 좌표의 앵커·핸들로 경로 객체를 만든다. 상자는 실제 곡선 기준이며 핸들은 상자 밖에 있을 수 있다. */
export function createPathNode(points: PathPoint[], closed: boolean): DesignNode {
    if (points.length < 2)
        throw new Error('경로에는 점이 2개 이상 필요합니다.');
    const bounds = pathBounds(points, closed);
    const minX = fixed(bounds.minX), minY = fixed(bounds.minY);
    const node = createNode('path');
    node.x = minX; node.y = minY;
    node.width = Math.max(1, fixed(bounds.maxX - minX)); node.height = Math.max(1, fixed(bounds.maxY - minY));
    node.path = { closed, points: points.map(item => ({ x: fixed(item.x - minX), y: fixed(item.y - minY), inX: fixed(item.inX - minX), inY: fixed(item.inY - minY), outX: fixed(item.outX - minX), outY: fixed(item.outY - minY) })) };
    return node;
}
/** 객체 로컬 좌표의 SVG path d 문자열. 모든 구간을 3차 베지어로 쓴다. */
export function pathToSvg(path: PathData): string {
    const [first, ...rest] = path.points;
    if (!first)
        return '';
    const segment = (from: PathPoint, to: PathPoint) => ' C ' + from.outX + ' ' + from.outY + ' ' + to.inX + ' ' + to.inY + ' ' + to.x + ' ' + to.y;
    let d = 'M ' + first.x + ' ' + first.y, previous = first;
    for (const item of rest) { d += segment(previous, item); previous = item; }
    return path.closed ? d + segment(previous, first) + ' Z' : d;
}
function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    return value as Record<string, unknown>;
}
function text(value: unknown, max = 10000): string {
    if (typeof value !== 'string' || value.length > max || [...value].some(char => char.charCodeAt(0) < 32 && ![9, 10, 13].includes(char.charCodeAt(0))))
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    return value;
}
function number(value: unknown, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    return value;
}
function color(value: unknown): string {
    const result = text(value, 7);
    if (!/^#[0-9a-f]{6}$/iu.test(result))
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    return result;
}
function list(value: unknown, max: number): unknown[] {
    if (!Array.isArray(value) || value.length > max)
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    return value as unknown[];
}
function pathData(value: unknown): PathData {
    const path = record(value);
    if (typeof path.closed !== 'boolean')
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    const coordinate = (value: unknown) => number(value, -16384, 16384);
    const points = list(path.points, PATH_POINT_LIMIT).map((value): PathPoint => {
        const item = record(value);
        return { x: coordinate(item.x), y: coordinate(item.y), inX: coordinate(item.inX), inY: coordinate(item.inY), outX: coordinate(item.outX), outY: coordinate(item.outY) };
    });
    if (points.length < 2)
        throw new Error('경로에는 점이 2개 이상 필요합니다.');
    return { closed: path.closed, points };
}
function dimension(value: unknown): number { const size = number(value, 1, 4096); if (!Number.isInteger(size))
    throw new Error('프레임 크기는 정수 px이어야 합니다.'); return size; }
/** 버전 1(페이지 = 흰 백지)을 버전 2로 바꾼다. 페이지 하나가 같은 크기의 프레임 하나가 되고 객체 좌표는 그대로다. */
function migrateV1(doc: Record<string, unknown>): Record<string, unknown> {
    const pages = Array.isArray(doc.pages) ? doc.pages : [];
    return { ...doc, version: 2, pages: pages.map(value => {
            const page = record(value);
            const width = typeof page.width === 'number' ? page.width : 0, height = typeof page.height === 'number' ? page.height : 0;
            const frameId = 'f-' + String(page.id).slice(0, 62);
            return { id: page.id, name: page.name, notes: '', frames: [{ id: frameId, name: page.name, x: Math.round((WORKSPACE.width - width) / 2), y: Math.round((WORKSPACE.height - height) / 2), width: page.width, height: page.height, background: page.background, notes: page.notes, clip: true }],
                nodes: Array.isArray(page.nodes) ? page.nodes.map(node => ({ ...record(node), frameId })) : page.nodes };
        }) };
}
export function validateDocument(value: unknown): DesignDocument {
    let doc = record(value);
    if (doc.version === 1)
        doc = migrateV1(doc);
    if (doc.version !== 2)
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    const ids = new Set<string>();
    const id = (value: unknown): string => {
        const result = text(value, 64);
        if (!/^[a-z][a-z0-9-]*$/u.test(result) || ids.has(result))
            throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
        ids.add(result);
        return result;
    };
    const tokens = record(doc.tokens);
    const pages = list(doc.pages, 30).map((value): DesignPage => {
        const page = record(value);
        const frames = list(page.frames, FRAME_LIMIT).map((value): DesignFrame => {
            const frame = record(value);
            if (typeof frame.clip !== 'boolean')
                throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
            const width = dimension(frame.width), height = dimension(frame.height);
            return { id: id(frame.id), name: text(frame.name, 200), x: number(frame.x, 0, WORKSPACE.width - width), y: number(frame.y, 0, WORKSPACE.height - height), width, height, background: color(frame.background), notes: text(frame.notes), clip: frame.clip };
        });
        const frameIds = new Set(frames.map(frame => frame.id));
        return { id: id(page.id), name: text(page.name, 200), notes: text(page.notes), frames,
            nodes: list(page.nodes, 500).map((value): DesignNode => {
                const node = record(value);
                const shadow = record(node.shadow);
                if (!['rectangle', 'ellipse', 'text', 'path'].includes(String(node.kind)) || typeof shadow.enabled !== 'boolean' || (node.kind === 'path') !== (node.path !== undefined) || (node.frameId !== undefined && !frameIds.has(text(node.frameId, 64))))
                    throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
                const path = node.kind === 'path' ? pathData(node.path) : undefined;
                return { id: id(node.id), kind: node.kind as DesignNode['kind'], name: text(node.name, 200), x: number(node.x, -10000, 10000), y: number(node.y, -10000, 10000), width: number(node.width, 1, 8192), height: number(node.height, 1, 8192),
                    rotation: number(node.rotation, -360, 360), fill: color(node.fill), stroke: color(node.stroke), strokeWidth: number(node.strokeWidth, 0, 100), radius: number(node.radius, 0, 4096), opacity: number(node.opacity, 0, 1),
                    text: text(node.text), fontFamily: text(node.fontFamily, 200), fontSize: number(node.fontSize, 1, 256), fontWeight: number(node.fontWeight, 100, 900), lineHeight: number(node.lineHeight, 0.5, 5), letterSpacing: number(node.letterSpacing, -20, 100), notes: text(node.notes),
                    shadow: { enabled: shadow.enabled, x: number(shadow.x, -200, 200), y: number(shadow.y, -200, 200), blur: number(shadow.blur, 0, 100), color: color(shadow.color), opacity: number(shadow.opacity, 0, 1) }, ...(path ? { path } : {}), ...(node.frameId !== undefined ? { frameId: text(node.frameId, 64) } : {}) };
            }) };
    });
    if (!pages.length)
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    const result: DesignDocument = { version: 2, title: text(doc.title, 200), guidelines: text(doc.guidelines), pages, tokens: {
            colors: list(tokens.colors, 100).map(value => { const token = record(value); return { name: text(token.name, 200), value: color(token.value) }; }),
            spacing: list(tokens.spacing, 100).map(value => number(value, 0, 4096)), radii: list(tokens.radii, 100).map(value => number(value, 0, 4096))
        } };
    if (new TextEncoder().encode(JSON.stringify(result, null, 2)).length > 5000000)
        throw new Error('원본 파일은 5MB 이하여야 합니다.');
    return result;
}
export function parseDocument(source: string): DesignDocument {
    if (new TextEncoder().encode(source).length > 5000000)
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    return validateDocument(JSON.parse(source) as unknown);
}
export function serializeDocument(doc: DesignDocument): string { return JSON.stringify(validateDocument(doc), null, 2); }
const xml = (value: string): string => value.replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] ?? char);
/** 프레임 출력 파일 이름(확장자 제외): 페이지 순번-프레임 순번-프레임 ID. */
export const frameFilename = (pageIndex: number, frameIndex: number, frame: DesignFrame): string => String(pageIndex + 1).padStart(2, '0') + '-' + String(frameIndex + 1).padStart(2, '0') + '-' + frame.id;
/** 회전을 반영한 객체의 축 정렬 상자(객체가 쓰는 좌표계 기준). */
export function nodeBounds(node: DesignNode): { left: number; top: number; right: number; bottom: number } {
    const angle = node.rotation * Math.PI / 180, cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
    const halfWidth = (node.width * cos + node.height * sin) / 2, halfHeight = (node.width * sin + node.height * cos) / 2;
    const cx = node.x + node.width / 2, cy = node.y + node.height / 2;
    return { left: cx - halfWidth, top: cy - halfHeight, right: cx + halfWidth, bottom: cy + halfHeight };
}
function nodeSvg(node: DesignNode, interactive: boolean): string {
    const shape = node.kind === 'rectangle' ? '<rect width="' + node.width + '" height="' + node.height + '" rx="' + Math.min(node.radius, node.width / 2, node.height / 2) + '"/>'
        : node.kind === 'ellipse' ? '<ellipse cx="' + node.width / 2 + '" cy="' + node.height / 2 + '" rx="' + node.width / 2 + '" ry="' + node.height / 2 + '"/>'
            : node.kind === 'path' ? '<path d="' + pathToSvg(node.path!) + '" stroke-linecap="round" stroke-linejoin="round"' + (node.path!.closed ? '' : ' fill="none"') + '/>'
                : '<text font-family="' + xml(node.fontFamily) + '" font-size="' + node.fontSize + '" font-weight="' + node.fontWeight + '" letter-spacing="' + node.letterSpacing + '">' + node.text.split('\n').map((line, index) => '<tspan x="0" y="' + (node.fontSize + index * node.fontSize * node.lineHeight) + '">' + xml(line) + '</tspan>').join('') + '</text>';
    const shadow = node.shadow;
    const filter = shadow.enabled ? '<defs><filter id="shadow-' + node.id + '" x="-100%" y="-100%" width="300%" height="300%"><feDropShadow dx="' + shadow.x + '" dy="' + shadow.y + '" stdDeviation="' + shadow.blur / 2 + '" flood-color="' + shadow.color + '" flood-opacity="' + shadow.opacity + '"/></filter></defs>' : '';
    return filter + '<g data-node-id="' + node.id + '" transform="translate(' + node.x + ' ' + node.y + ') rotate(' + node.rotation + ' ' + node.width / 2 + ' ' + node.height / 2 + ')" fill="' + node.fill + '" stroke="' + node.stroke + '" stroke-width="' + node.strokeWidth + '" opacity="' + node.opacity + '"' + (shadow.enabled ? ' filter="url(#shadow-' + node.id + ')"' : '') + '>' + (interactive && (node.kind === 'text' || node.kind === 'path') ? '<rect width="' + node.width + '" height="' + node.height + '" fill="transparent" stroke="none" pointer-events="all"/>' : '') + shape + (interactive && node.kind === 'path' ? '<path d="' + pathToSvg(node.path!) + '" fill="none" stroke="transparent" stroke-width="' + (node.strokeWidth + 10) + '" stroke-linecap="round" stroke-linejoin="round" pointer-events="stroke"/>' : '') + '</g>';
}
function findFrame(document: DesignDocument, pageId: string, frameId: string): { page: DesignPage; frame: DesignFrame } {
    const page = validateDocument(document).pages.find(page => page.id === pageId), frame = page?.frames.find(frame => frame.id === frameId);
    if (!page || !frame)
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    return { page, frame };
}
/** 프레임 출력용 SVG. 그 프레임 소속 객체만 프레임 기준 좌표로 담고 프레임 경계로 자른다. */
export function renderFrameSvg(document: DesignDocument, pageId: string, frameId: string): string {
    const { page, frame } = findFrame(document, pageId, frameId);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + frame.width + '" height="' + frame.height + '" viewBox="0 0 ' + frame.width + ' ' + frame.height + '"><rect width="100%" height="100%" fill="' + frame.background + '"/>' + page.nodes.filter(node => node.frameId === frame.id).map(node => nodeSvg(node, false)).join('') + '</svg>';
}
/** 편집기용 페이지 전체 SVG(작업공간 크기). 프레임은 자체 좌표계와 잘림을 갖고, 페이지 직속 객체가 위에 그려진다. */
export function renderPageSvg(document: DesignDocument, pageId: string, interactive = false): string {
    const page = validateDocument(document).pages.find(page => page.id === pageId);
    if (!page)
        throw new Error('디자인 데이터의 형식 또는 값이 올바르지 않습니다.');
    const frames = page.frames.map(frame => '<svg data-frame-id="' + frame.id + '" x="' + frame.x + '" y="' + frame.y + '" width="' + frame.width + '" height="' + frame.height + '" overflow="' + (frame.clip ? 'hidden' : 'visible') + '"><rect data-frame-background="' + frame.id + '" width="' + frame.width + '" height="' + frame.height + '" fill="' + frame.background + '"/>' + page.nodes.filter(node => node.frameId === frame.id).map(node => nodeSvg(node, interactive)).join('') + '</svg>').join('');
    const loose = page.nodes.filter(node => node.frameId === undefined).map(node => nodeSvg(node, interactive)).join('');
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + WORKSPACE.width + '" height="' + WORKSPACE.height + '" viewBox="0 0 ' + WORKSPACE.width + ' ' + WORKSPACE.height + '">' + frames + loose + '</svg>';
}
const cell = (value: string): string => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/\|/gu, '&#124;').replace(/[\r\n]/gu, ' ');
function nodeSpec(node: DesignNode, layer: number, frame?: DesignFrame): string[] {
    const properties = [
        ['ID / 종류 / 레이어', node.id + ' / ' + node.kind + ' / ' + layer],
        ['위치 (x, y)', node.x + ', ' + node.y + ' px' + (frame ? ' (프레임 기준)' : ' (페이지 기준)')], ['크기 (w, h)', node.width + ', ' + node.height + ' px'],
        ['회전', node.rotation + ' deg'], ['채우기 / 테두리', node.fill + ' / ' + node.stroke], ['테두리 두께', node.strokeWidth + ' px'], ['불투명도', String(node.opacity)]
    ];
    if (node.kind === 'rectangle')
        properties.push(['모서리', node.radius + ' px']);
    if (node.kind === 'path')
        properties.push(['경로', (node.path!.closed ? '닫힘' : '열림 (채우기 없음)') + ' / 점 ' + node.path!.points.length + '개']);
    if (node.kind === 'text')
        properties.push(['글꼴', cell(node.fontFamily) + ' / ' + node.fontSize + ' px / ' + node.fontWeight], ['행간 / 자간', node.lineHeight + ' 배 / ' + node.letterSpacing + ' px']);
    properties.push(['그림자', node.shadow.enabled ? 'x ' + node.shadow.x + ' px / y ' + node.shadow.y + ' px / blur ' + node.shadow.blur + ' px / ' + node.shadow.color + ' / opacity ' + node.shadow.opacity : '없음']);
    if (frame) {
        const box = nodeBounds(node), round = (value: number) => Math.round(value * 100) / 100;
        const over = [['왼쪽', -box.left], ['위', -box.top], ['오른쪽', box.right - frame.width], ['아래', box.bottom - frame.height]].filter(([, value]) => (value as number) > 0.005).map(([side, value]) => side + ' ' + round(value as number) + ' px');
        if (over.length)
            properties.push(['프레임 넘침', over.join(' / ') + (frame.clip ? ' (출력에서 잘림)' : ' (자르기 꺼짐, 출력 이미지 밖은 표시 안 됨)')]);
    }
    const lines = ['#### ' + cell(node.name), '', '| 속성 | 값 |', '| --- | --- |', ...properties.map(([key, value]) => '| ' + key + ' | ' + value + ' |'), ''];
    if (node.kind === 'path')
        lines.push('SVG 경로 (객체 로컬 px): `' + pathToSvg(node.path!) + '`', '');
    if (node.kind === 'text')
        lines.push('내용: ' + cell(node.text), '');
    lines.push('설계 의도: ' + cell(node.notes), '');
    return lines;
}
/** 명세. pageId·frameId를 주면 그 페이지·프레임만 담는다. 프레임 소속 객체는 프레임 기준 수치, 페이지 직속 객체는 출력 제외로 따로 적는다. */
export function exportSpecification(document: DesignDocument, pageId?: string, frameId?: string): string {
    const doc = validateDocument(document);
    const lines = ['# ' + cell(doc.title), '', '## 공통 디자인 명세', '', '좌표·크기·간격·테두리·그림자는 px, 회전은 deg, 불투명도는 0~1, 행간은 글꼴 크기의 배수입니다. 프레임 소속 객체의 좌표는 프레임 왼쪽 위 기준입니다.', '', cell(doc.guidelines), '', '### 컬러', '', '| 이름 | HEX |', '| --- | --- |', ...doc.tokens.colors.map(token => '| ' + cell(token.name) + ' | ' + token.value + ' |'), '', '간격: ' + doc.tokens.spacing.join(', ') + ' px', '모서리: ' + doc.tokens.radii.join(', ') + ' px', ''];
    doc.pages.forEach((page, pageIndex) => {
        if (pageId && page.id !== pageId)
            return;
        lines.push('## ' + (pageIndex + 1) + '. ' + cell(page.name), '', cell(page.notes), '');
        page.frames.forEach((frame, frameIndex) => {
            if (frameId && frame.id !== frameId)
                return;
            const file = frameFilename(pageIndex, frameIndex, frame);
            lines.push('### ' + (pageIndex + 1) + '-' + (frameIndex + 1) + '. ' + cell(frame.name), '', '프레임: ' + frame.width + ' × ' + frame.height + ' px / 배경 ' + frame.background + ' / 페이지 위치 ' + frame.x + ', ' + frame.y + ' px / 내용 자르기 ' + (frame.clip ? '켜짐' : '꺼짐'), '', cell(frame.notes), '', '![프레임 미리보기](./' + file + '.png)', '', '[SVG 원본](./' + file + '.svg)', '');
            page.nodes.forEach((node, layer) => { if (node.frameId === frame.id) lines.push(...nodeSpec(node, layer, frame)); });
        });
        const loose = page.nodes.map((node, layer) => [node, layer] as const).filter(([node]) => node.frameId === undefined);
        if (!frameId && loose.length) {
            lines.push('### 캔버스 객체 (프레임 밖, 출력 제외)', '');
            loose.forEach(([node, layer]) => lines.push(...nodeSpec(node, layer)));
        }
    });
    lines.push('## 렌더링 범위', '', '폰트는 실행 환경에 설치된 글꼴을 사용합니다. 폰트가 다르면 PNG·SVG 외형이 달라질 수 있습니다. 텍스트는 명시적 줄바꿈을 사용하며 자동 줄바꿈은 하지 않습니다. 그림자 blur는 SVG 표준편차의 2배입니다. 경로는 객체 왼쪽 위 기준 로컬 px의 3차 베지어이며 열린 경로는 채우지 않습니다. PNG·SVG는 프레임 단위이며 그 프레임 소속 객체만 프레임 영역으로 잘라 담습니다. 페이지 직속 객체는 출력하지 않습니다.');
    return lines.join('\n');
}
export interface History {
    past: DesignDocument[];
    present: DesignDocument;
    future: DesignDocument[];
}
export const createHistory = (doc: DesignDocument): History => ({ past: [], present: validateDocument(doc), future: [] });
export function commit(history: History, document: DesignDocument): History {
    const next = validateDocument(document);
    if (JSON.stringify(next) === JSON.stringify(history.present))
        return history;
    return { past: [...history.past.slice(-49), history.present], present: next, future: [] };
}
export function undo(history: History): History { const previous = history.past.at(-1); return previous ? { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] } : history; }
export function redo(history: History): History { const next = history.future[0]; return next ? { past: [...history.past, history.present], present: next, future: history.future.slice(1) } : history; }
export { createZip } from './zip.ts';
export type { ZipEntry } from './zip.ts';
