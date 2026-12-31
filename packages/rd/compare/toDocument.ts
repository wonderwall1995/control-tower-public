import { createDocument, createFrame, createNode, validateDocument, type DesignDocument, type DesignNode } from '../core/index.ts';
import { parseColors, type Rgba } from './color.ts';
import { describeElement } from './compare.ts';
import type { RecordedElement, ScreenRecord } from './record.ts';

/**
 * 화면 구조 기록 → Rusty-Design 문서 변환.
 * 원본 기록·스크린샷이 진실이고, 문서는 그것을 편집기에서 보기 위한 화면이다.
 * 그래서 노드마다 출처(요소 index)를 남기고, 문서 모델로 옮기지 못한 정보는 손실로 기록한다.
 * 손실이 기록되지 않았는데 다시 그린 결과가 원래 화면과 다르면 변환기 버그 후보다(충실도 검사).
 */

export type LossCode =
    | 'node-limit' // 문서의 페이지당 객체 수 제한으로 뺌
    | 'outside-frame' // 프레임(최대 4096px) 밖이라 뺌
    | 'clipped-out' // 조상의 overflow 잘림으로 보이지 않아 뺌
    | 'clip-approx' // 일부만 잘리는 글자: 문서 모델에 잘림 영역이 없어 잘리지 않은 채로
    | 'alpha-color' // 반투명 색: 색은 불투명으로, 투명도는 객체 불투명도로 근사
    | 'transparent-fill' // 배경 없는 테두리·그림자 상자: 문서 모델에 채우기 없음이 없어 뒤 배경색으로 채움
    | 'background-image' // 그라데이션·이미지 배경을 회색 자리표시로
    | 'image-placeholder' // 이미지·영상·canvas 내용 없이 자리표시
    | 'vector-placeholder' // svg 도형 없이 자리표시
    | 'masked' // 비교 제외 영역은 내용 없이 자리표시
    | 'border-mixed' // 변마다 다른 테두리를 첫 변 기준으로
    | 'radius-mixed' // 모서리마다 다른 둥글기를 첫 모서리 기준으로
    | 'shadow-approx' // 여러 겹·inset·spread 그림자를 첫 그림자로 근사하거나 뺌
    | 'text-align' // 가운데·오른쪽 정렬을 왼쪽 정렬로
    | 'text-wrap' // 여러 줄 텍스트: 문서 모델은 자동 줄바꿈이 없어 한 줄로
    | 'text-overflow' // 추정 글자 폭이 상자보다 넓음: 원래 화면에서는 줄바꿈·잘림·말줄임이 있었을 수 있다
    | 'text-decoration' // 밑줄·취소선 없음
    | 'font-fallback' // 글꼴 목록 중 첫 글꼴만
    | 'z-order' // z-index를 문서 순서로 근사
    | 'value-clamped' // 문서 모델 범위로 값을 자름
    | 'control-appearance'; // 체크박스·색·범위·선택 상자 등 브라우저 고유 모양을 상자로 근사

export interface ConversionLoss {
    element: number;
    label: string;
    code: LossCode;
    detail?: string;
}

export interface ConversionTrace {
    nodeId: string;
    element: number;
    /** 같은 요소에서 나온 노드의 역할: 배경 상자·글자·자리표시 */
    part: 'box' | 'text' | 'placeholder';
}

export interface ConversionResult {
    document: DesignDocument;
    pageId: string;
    frameId: string;
    trace: ConversionTrace[];
    losses: ConversionLoss[];
    summary: { elements: number; nodes: number; skipped: number; losses: Partial<Record<LossCode, number>> };
}

export interface ConversionOptions {
    /** 페이지당 최대 노드 수. 문서 모델 상한 500 */
    maxNodes: number;
}

const MAX_FRAME = 4096;
const MEDIA = new Set(['img', 'picture', 'video', 'canvas']);
/** 값을 글자로 보여 주지 않고 브라우저 고유 모양으로 그리는 입력 */
const NATIVE_CONTROLS = new Set(['checkbox', 'radio', 'color', 'range', 'file', 'select', 'progress', 'meter']);
/** CSS 줄 상자의 기준선은 대략 글꼴 크기의 0.88 아래(어센트), SVG text는 위에서 fontSize. 그 차이 비율 */
const BASELINE_SHIFT = 0.12;

function intersect(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y };
}

/** 글자 폭 추정(측정 없이): 한글·한자·전각 1em, 고정폭 0.6em, 그 밖 0.55em */
export function estimateTextWidth(text: string, fontSize: number, letterSpacing: number, monospace: boolean): number {
    let width = 0;
    for (const char of text) {
        const code = char.codePointAt(0) ?? 0;
        width += (code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xff60))) ? fontSize : fontSize * (monospace ? 0.6 : 0.55);
        width += letterSpacing;
    }
    return width;
}

function transform(text: string, mode: string | undefined): string {
    if (mode === 'uppercase')
        return text.toUpperCase();
    if (mode === 'lowercase')
        return text.toLowerCase();
    if (mode === 'capitalize')
        return text.replace(/(^|\s)(\S)/g, (_, space: string, letter: string) => space + letter.toUpperCase());
    return text;
}
const PLACEHOLDER_FILL = '#d9d9d9';
const MASK_FILL = '#f0abfc';

function hex([r, g, b]: Rgba): string {
    const part = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
    return '#' + part(r) + part(g) + part(b);
}

function px(value: string): number {
    const number = parseFloat(value);
    return Number.isFinite(number) ? number : 0;
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

const round = (value: number) => Math.round(value * 100) / 100;

interface Shadow { x: number; y: number; blur: number; color: Rgba; exact: boolean }

/** 계산된 box-shadow의 첫 그림자. 여러 겹·inset·spread면 exact=false */
function parseShadow(value: string): Shadow | null {
    if (!value || value === 'none')
        return null;
    const layers = value.split(/,(?![^(]*\))/);
    const first = layers[0]!.trim();
    const color = parseColors(first)[0];
    const lengths = first.replace(/rgba?\([^)]*\)/, '').trim().split(/\s+/).filter(token => /^-?[\d.]+px$/.test(token)).map(px);
    if (!color || lengths.length < 2)
        return null;
    const spread = lengths[3] ?? 0;
    return { x: lengths[0]!, y: lengths[1]!, blur: lengths[2] ?? 0, color, exact: layers.length === 1 && !/inset/.test(first) && spread === 0 };
}

/** 기록 하나를 문서 하나(페이지 1·프레임 1)로 바꾼다. */
export function recordToDocument(record: ScreenRecord, options: Partial<ConversionOptions> = {}): ConversionResult {
    const maxNodes = clamp(options.maxNodes ?? 500, 1, 500);
    const document = createDocument();
    document.title = record.name.slice(0, 200);
    document.guidelines = '화면 구조 기록에서 변환: ' + record.environment.url + ' · ' + record.capturedAt;
    // 화면의 디자인 토큰은 기록으로 알 수 없다. 기본 토큰을 두면 기획으로 쓸 때 토큰 밖 색 점검이 잘못 나오므로 비운다.
    document.tokens = { colors: [], spacing: [], radii: [] };
    const page = document.pages[0]!;
    page.name = record.name.slice(0, 200);
    const width = clamp(Math.round(record.environment.viewport.width), 1, MAX_FRAME);
    const height = clamp(Math.round(Math.max(record.document.height, record.environment.viewport.height)), 1, MAX_FRAME);
    const frame = createFrame(record.name.slice(0, 200), width, height);
    page.frames = [frame];
    page.notes = '원본 화면 ' + record.environment.viewport.width + '×' + record.environment.viewport.height + ', 문서 ' + record.document.width + '×' + record.document.height + ' px. 노드 메모의 #은 기록의 요소 index.';

    const losses: ConversionLoss[] = [];
    const trace: ConversionTrace[] = [];
    const loss = (element: RecordedElement, code: LossCode, detail?: string) => losses.push({ element: element.index, label: describeElement(element), code, ...(detail ? { detail } : {}) });

    // 노드 예산: 뷰포트 안(보이는 비율이 있는) 요소를 먼저, 그다음 문서 순서.
    const inFrame = record.elements.filter(element => {
        const inside = element.box.x < width && element.box.y < height && element.box.x + element.box.w > 0 && element.box.y + element.box.h > 0;
        if (!inside)
            loss(element, 'outside-frame', element.box.x + ',' + element.box.y);
        return inside;
    });
    const plans = inFrame.map(element => ({ element, nodes: plan(element) }));
    const priority = [...plans].sort((a, b) => Number(b.element.visibleRatio !== null) - Number(a.element.visibleRatio !== null) || a.element.index - b.element.index);
    const kept = new Set<number>();
    let budget = maxNodes;
    for (const { element, nodes } of priority) {
        if (nodes.length === 0)
            continue;
        if (nodes.length > budget) {
            loss(element, 'node-limit');
            continue;
        }
        budget -= nodes.length;
        kept.add(element.index);
    }

    // 최상위 레이어(모달 dialog 등)와 그 자손은 문서 순서와 관계없이 맨 위: 나머지를 먼저, 그다음 레이어마다 배경막 → 자손.
    const layerOf = (element: RecordedElement): number => {
        let current: RecordedElement | undefined = element;
        let guard = 0;
        while (current && guard++ < 512) {
            if (current.topLayer)
                return current.index;
            current = current.parent >= 0 ? record.elements[current.parent] : undefined;
        }
        return -1;
    };
    const layers = new Map<number, typeof plans>();
    for (const item of plans) {
        const layer = layerOf(item.element);
        layers.set(layer, [...(layers.get(layer) ?? []), item]);
    }
    const ordered: { backdrop?: RecordedElement; item?: (typeof plans)[number] }[] = [];
    for (const item of layers.get(-1) ?? [])
        ordered.push({ item });
    for (const [layer, items] of layers) {
        if (layer < 0)
            continue;
        ordered.push({ backdrop: record.elements[layer]! });
        for (const item of items)
            ordered.push({ item });
    }
    for (const { backdrop, item } of ordered) {
        if (backdrop) {
            const color = parseColors(backdrop.topLayer!.backdrop)[0];
            if (color && color[3] > 0) {
                const node = createNode('rectangle');
                node.name = '배경막 · ' + describeElement(backdrop).slice(0, 180);
                Object.assign(node, { x: 0, y: 0, width: width, height: height, fill: hex(color), strokeWidth: 0, opacity: clamp(round(color[3]), 0, 1), text: '', frameId: frame.id, notes: record.name + '#' + backdrop.index + ' ::backdrop' });
                page.nodes.push(node);
                trace.push({ nodeId: node.id, element: backdrop.index, part: 'box' });
            }
            continue;
        }
        const { element, nodes } = item!;
        if (!kept.has(element.index))
            continue;
        if (element.style.zIndex !== 'auto' && element.style.zIndex !== '0')
            loss(element, 'z-order', 'z-index ' + element.style.zIndex);
        const built = nodes.map(build => ({ node: build(), part: build.part }));
        // 메모: 출처·원래 종류·원래 상자·이 요소의 손실 코드·구조 경로. 기획 화면으로 다시 읽을 때(4단계) 근사한 값을 가려낸다.
        // (글자 노드는 기준선 보정으로 위치가 달라서 원래 상자를 쓴다.)
        const codes = [...new Set(losses.filter(item => item.element === element.index).map(item => item.code))];
        const notes = record.name + '#' + element.index + ' kind=' + element.kind + ' box=' + [element.box.x, element.box.y, element.box.w, element.box.h].map(round).join(',') + (codes.length ? ' loss=' + codes.join(',') : '') + ' ' + element.path.slice(0, 800);
        for (const { node, part } of built) {
            node.frameId = frame.id;
            node.notes = notes;
            page.nodes.push(node);
            trace.push({ nodeId: node.id, element: element.index, part });
        }
    }

    /** 요소 뒤에 보일 가장 가까운 조상의 불투명 배경색. 없으면 흰색 */
    function behind(element: RecordedElement): string {
        let current = element.parent >= 0 ? record.elements[element.parent] : undefined;
        let guard = 0;
        while (current && guard++ < 512) {
            const color = parseColors(current.style.backgroundColor)[0];
            if (color && color[3] > 0)
                return hex(color);
            current = current.parent >= 0 ? record.elements[current.parent] : undefined;
        }
        return '#ffffff';
    }

    /** 요소 하나를 노드 생성 함수 목록으로(예산 계산을 위해 먼저 개수만 정한다). */
    function plan(element: RecordedElement): (Builder)[] {
        const style = element.style;
        // 조상의 overflow 잘림을 반영한 보이는 상자
        const box = element.clip ? intersect(element.box, element.clip) : element.box;
        if (box.w <= 0 || box.h <= 0) {
            loss(element, 'clipped-out');
            return [];
        }
        const base = (kind: DesignNode['kind'], name: string, fill: string, opacity: number): DesignNode => {
            const node = createNode(kind);
            node.name = name.slice(0, 200);
            node.x = round(box.x);
            node.y = round(box.y);
            node.width = clamp(round(box.w), 1, 8192);
            node.height = clamp(round(box.h), 1, 8192);
            node.fill = fill;
            node.strokeWidth = 0;
            node.opacity = clamp(round(opacity), 0, 1);
            node.text = '';
            return node;
        };
        const builders: Builder[] = [];
        const label = describeElement(element);
        if (element.masked) {
            builders.push(builder('placeholder', () => {
                loss(element, 'masked');
                return base('rectangle', '비교 제외 · ' + label, MASK_FILL, 1);
            }));
            return builders;
        }
        if ((element.kind === 'image' && MEDIA.has(element.tag)) || element.kind === 'vector') {
            builders.push(builder('placeholder', () => {
                loss(element, element.kind === 'image' ? 'image-placeholder' : 'vector-placeholder');
                if (element.kind === 'image') {
                    const node = base('rectangle', '이미지 · ' + label, PLACEHOLDER_FILL, style.opacity);
                    node.radius = px(style.borderRadius);
                    return node;
                }
                // 벡터: 도형을 옮기지 못하므로 뒤 배경색으로 채우고 글자색 윤곽만 그린다(큰 svg가 화면을 덮지 않게).
                const color = parseColors(style.color)[0];
                const node = base('rectangle', '벡터 · ' + label, behind(element), style.opacity);
                node.stroke = color ? hex(color) : '#9ca3af';
                node.strokeWidth = 1;
                return node;
            }));
            return builders;
        }
        // 배경·테두리·그림자가 있으면 상자
        const background = parseColors(style.backgroundColor)[0];
        const borderWidths = style.borderWidth.split(' ').map(px);
        const borderStyles = style.borderStyle.split(' ');
        const borderColors = parseColors(style.borderColor);
        // 두께가 있고 none이 아니며 색이 완전히 투명하지 않은 변만 보이는 테두리
        const sideVisible = (index: number) => (borderWidths[index] ?? 0) > 0 && !['none', 'hidden'].includes(borderStyles[index] ?? 'none') && ((borderColors[index] ?? borderColors[0])?.[3] ?? 0) > 0;
        const borderVisible = borderWidths.some((_, index) => sideVisible(index));
        const shadow = parseShadow(style.boxShadow);
        const hasImage = style.backgroundImage && style.backgroundImage !== 'none';
        if ((background && background[3] > 0) || borderVisible || shadow || hasImage) {
            builders.push(builder('box', () => {
                // 배경 무늬·그라데이션은 옮기지 못하므로 배경색이 있으면 그 색으로, 없으면 회색 자리표시로
                const fillColor = background && background[3] > 0 ? background : null;
                let opacity = style.opacity;
                let fill = PLACEHOLDER_FILL;
                if (hasImage)
                    loss(element, 'background-image', style.backgroundImage.slice(0, 80));
                if (fillColor) {
                    fill = hex(fillColor);
                    if (fillColor[3] < 1) {
                        loss(element, 'alpha-color', 'background ' + style.backgroundColor);
                        opacity *= fillColor[3];
                    }
                }
                const node = base('rectangle', '상자 · ' + label, fill, hasImage || fillColor ? opacity : style.opacity);
                if (!hasImage && !fillColor) {
                    // 배경 없이 테두리·그림자만: 문서 모델에 '채우기 없음'이 없어 뒤에 보일 조상 배경색으로 채운다.
                    node.fill = behind(element);
                    loss(element, 'transparent-fill', '뒤 배경 ' + node.fill);
                }
                if (borderVisible) {
                    const first = borderWidths.findIndex((_, index) => sideVisible(index));
                    const color = borderColors[first] ?? borderColors[0];
                    node.strokeWidth = clamp(borderWidths[first]!, 0, 100);
                    node.stroke = color ? hex(color) : '#000000';
                    if (new Set(borderWidths).size > 1 || new Set(borderStyles).size > 1 || new Set(borderColors.map(color => color.join(','))).size > 1)
                        loss(element, 'border-mixed', style.borderWidth + ' / ' + style.borderStyle);
                    if (color && color[3] < 1)
                        loss(element, 'alpha-color', 'border ' + style.borderColor);
                }
                const radii = style.borderRadius.split(' ');
                node.radius = clamp(px(radii[0] ?? '0'), 0, 4096);
                if (new Set(radii).size > 1 || /%/.test(style.borderRadius))
                    loss(element, 'radius-mixed', style.borderRadius);
                if (shadow) {
                    node.shadow = { enabled: true, x: clamp(shadow.x, -200, 200), y: clamp(shadow.y, -200, 200), blur: clamp(shadow.blur, 0, 100), color: hex(shadow.color), opacity: clamp(round(shadow.color[3]), 0, 1) };
                    if (!shadow.exact)
                        loss(element, 'shadow-approx', style.boxShadow.slice(0, 120));
                }
                return node;
            }));
        }
        const control = element.control;
        if (control && NATIVE_CONTROLS.has(control.type)) {
            builders.push(builder('placeholder', () => {
                loss(element, 'control-appearance', control.type);
                const swatch = control.color && /^#[0-9a-f]{6}$/i.test(control.color) ? control.color.toLowerCase() : null;
                // 색 입력은 안쪽 견본을 그 색으로, 나머지는 글자색 윤곽만
                const color = parseColors(style.color)[0];
                const node = base('rectangle', '입력 모양 · ' + label, swatch ?? behind(element), style.opacity);
                const inset = swatch ? 6 : 0;
                node.x = round(box.x + inset);
                node.y = round(box.y + inset);
                node.width = clamp(round(box.w - inset * 2), 1, 8192);
                node.height = clamp(round(box.h - inset * 2), 1, 8192);
                if (!swatch) {
                    node.stroke = color ? hex(color) : '#9ca3af';
                    node.strokeWidth = 1;
                }
                return node;
            }));
        }
        const shown = element.text;
        if (shown) {
            builders.push(builder('text', () => {
                const color = parseColors(style.color)[0];
                let opacity = style.opacity;
                if (color && color[3] < 1) {
                    loss(element, 'alpha-color', 'color ' + style.color);
                    opacity *= color[3];
                }
                const node = base('text', '글자 · ' + label, color ? hex(color) : '#000000', opacity);
                node.text = transform(shown, style.textTransform);
                const families = style.fontFamily.split(',').map(family => family.trim().replace(/^["']|["']$/g, ''));
                node.fontFamily = (families[0] || 'sans-serif').slice(0, 200);
                if (families.length > 1)
                    loss(element, 'font-fallback', style.fontFamily.slice(0, 120));
                const size = px(style.fontSize) || 16;
                node.fontSize = clamp(size, 1, 256);
                const weight = style.fontWeight === 'bold' ? 700 : style.fontWeight === 'normal' ? 400 : Number(style.fontWeight);
                node.fontWeight = clamp(Number.isFinite(weight) ? Math.round(weight) : 400, 100, 900);
                const lineHeight = style.lineHeight === 'normal' ? 1.2 : px(style.lineHeight) / size;
                node.lineHeight = clamp(round(lineHeight), 0.5, 5);
                node.letterSpacing = clamp(style.letterSpacing === 'normal' ? 0 : px(style.letterSpacing), -20, 100);
                // 글자는 안쪽 여백·테두리 안(content box)에 놓고, 줄 높이 안의 기준선 위치를 SVG 기준(위에서 fontSize)에 맞춘다.
                const [padTop, padRight, padBottom, padLeft] = (style.padding ?? '0px 0px 0px 0px').split(' ').map(px);
                const [borderTop, borderRight, borderBottom, borderLeft] = style.borderWidth.split(' ').map(px);
                const content = {
                    x: element.box.x + (padLeft ?? 0) + (borderLeft ?? 0),
                    y: element.box.y + (padTop ?? 0) + (borderTop ?? 0),
                    w: element.box.w - (padLeft ?? 0) - (padRight ?? 0) - (borderLeft ?? 0) - (borderRight ?? 0),
                    h: element.box.h - (padTop ?? 0) - (padBottom ?? 0) - (borderTop ?? 0) - (borderBottom ?? 0),
                };
                const lineBox = size * node.lineHeight;
                // 입력란은 한 줄 글자를 세로 가운데에 둔다.
                const centered = ['input', 'select', 'button'].includes(element.tag) ? Math.max(0, (content.h - lineBox) / 2) : 0;
                const baseline = (lineBox - size) / 2 - size * BASELINE_SHIFT;
                node.x = round(content.x);
                node.y = round(content.y + centered + baseline);
                node.width = clamp(round(content.w), 1, 8192);
                node.height = clamp(round(content.h), 1, 8192);
                if (element.clip && (box.w < element.box.w || box.h < element.box.h))
                    loss(element, 'clip-approx');
                // 여러 줄 여부는 여백·테두리를 뺀 내용 높이로 본다.
                const multiline = content.h > size * lineHeight * 1.5;
                if (multiline)
                    loss(element, 'text-wrap', '내용 높이 ' + round(content.h) + 'px');
                const estimated = estimateTextWidth(node.text, size, node.letterSpacing, /mono/i.test(style.fontFamily));
                if (estimated > content.w * 1.1 && !multiline)
                    loss(element, 'text-overflow', '추정 폭 ' + Math.round(estimated) + 'px > ' + Math.round(content.w) + 'px');
                if (size !== node.fontSize || round(lineHeight) !== node.lineHeight)
                    loss(element, 'value-clamped', 'font ' + style.fontSize + ' / ' + style.lineHeight);
                if (!['start', 'left', 'justify', '-webkit-left'].includes(style.textAlign))
                    loss(element, 'text-align', style.textAlign);

                if (style.textDecoration && !style.textDecoration.startsWith('none'))
                    loss(element, 'text-decoration', style.textDecoration.slice(0, 80));
                return node;
            }));
        }
        return builders;
    }

    validateDocument(document);
    const counts: Partial<Record<LossCode, number>> = {};
    for (const item of losses)
        counts[item.code] = (counts[item.code] ?? 0) + 1;
    return {
        document,
        pageId: page.id,
        frameId: frame.id,
        trace,
        losses,
        summary: { elements: record.elements.length, nodes: page.nodes.length, skipped: record.elements.length - kept.size, losses: counts },
    };
}

type Builder = (() => DesignNode) & { part: ConversionTrace['part'] };

function builder(part: ConversionTrace['part'], build: () => DesignNode): Builder {
    return Object.assign(build, { part });
}
