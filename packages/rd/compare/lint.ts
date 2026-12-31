import { deltaE, parseColors, type Rgba } from './color.ts';
import { describeElement } from './compare.ts';
import type { Box, RecordedElement, ScreenRecord } from './record.ts';

/**
 * 5단계: 화면 하나의 디자인 점검 규칙(정합성). 테스트마다 규칙 문서를 쓰지 않고 기본 규칙과 화면 자체·기획 토큰에서 도출한다.
 * 회귀 비교와 달리 "이 화면이 스스로 어긋나 있는가"를 본다. 발견은 디버그를 위해 근거 값과 상자를 함께 남긴다.
 */

export type LintRule = 'clipped-text' | 'horizontal-overflow' | 'occluded' | 'near-color' | 'off-palette' | 'near-alignment' | 'uneven-spacing' | 'near-font-size';

export const LINT_LABEL: Record<LintRule, string> = {
    'clipped-text': '잘린 글자',
    'horizontal-overflow': '가로 넘침',
    occluded: '가려짐',
    'near-color': '거의 같은 색',
    'off-palette': '토큰 밖 색',
    'near-alignment': '거의 맞춘 정렬',
    'uneven-spacing': '간격 불일치',
    'near-font-size': '거의 같은 글자 크기',
};

export interface LintFinding {
    id: string;
    rule: LintRule;
    /** warn: 사용자가 볼 수 있는 결함(잘림·가림·넘침), info: 일관성(색·정렬·간격·글자 크기) */
    severity: 'warn' | 'info';
    /** 주 요소 index(없으면 화면 전체) */
    element: number | null;
    /** 관련 요소(가린 요소, 기준이 된 형제 등) */
    related: number[];
    label: string;
    message: string;
    box?: Box;
    /** 회귀 비교에서 기준 화면에 없던 발견 */
    isNew?: boolean;
}

export interface LintOptions {
    /** 기획 문서의 색 토큰(#rrggbb). 있으면 토큰 밖 색을 본다 */
    palette: string[];
    /** 거의 같은 색으로 보는 ΔE 상한(이보다 작고 0보다 크면). 기본 2.3(겨우 구분되는 차이) */
    nearColor: number;
    /** 토큰 밖으로 보는 최소 ΔE. 기본 5 */
    offPalette: number;
    /** 정렬·간격 어긋남으로 보는 범위(px). 기본 0.5 초과 3 이하 */
    nearPixels: [number, number];
    /** 가려짐으로 보는 보이는 비율 상한. 기본 0.9 */
    occludedBelow: number;
}

export const DEFAULT_LINT_OPTIONS: LintOptions = { palette: [], nearColor: 2.3, offPalette: 5, nearPixels: [0.5, 3], occludedBelow: 0.9 };

const round = (value: number) => Math.round(value * 100) / 100;

function hex([r, g, b]: Rgba): string {
    return '#' + [r, g, b].map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
}

/** 요소의 보이는 색들(글자색은 글자가 있을 때, 배경색은 불투명할 때, 테두리는 보일 때) */
function colorsOf(element: RecordedElement): { color: Rgba; property: string }[] {
    const out: { color: Rgba; property: string }[] = [];
    const style = element.style;
    const text = parseColors(style.color)[0];
    if (text && text[3] > 0 && element.kind === 'text' && element.text)
        out.push({ color: text, property: 'color' });
    const background = parseColors(style.backgroundColor)[0];
    if (background && background[3] > 0)
        out.push({ color: background, property: 'backgroundColor' });
    const widths = style.borderWidth.split(' ').map(parseFloat);
    const styles = style.borderStyle.split(' ');
    const borders = parseColors(style.borderColor);
    widths.forEach((width, index) => {
        const color = borders[index] ?? borders[0];
        if (width > 0 && !['none', 'hidden'].includes(styles[index] ?? 'none') && color && color[3] > 0)
            out.push({ color, property: 'borderColor' });
    });
    return out;
}

function isAncestor(record: ScreenRecord, ancestor: number, index: number): boolean {
    let current = record.elements[index];
    let guard = 0;
    while (current && current.parent >= 0 && guard++ < 512) {
        if (current.parent === ancestor)
            return true;
        current = record.elements[current.parent];
    }
    return false;
}

/** 덮을 수 있는 요소: 반 넘게 불투명한 배경·배경 이미지가 있거나 이미지·글자·조작 요소 */
function paintsOver(element: RecordedElement): boolean {
    if (element.kind === 'image' || element.kind === 'text' || element.kind === 'control' || element.kind === 'vector')
        return true;
    const background = parseColors(element.style.backgroundColor)[0];
    return (background !== undefined && background[3] >= 0.5) || (element.style.backgroundImage !== '' && element.style.backgroundImage !== 'none');
}

/** 두 상자가 가로·세로 모두 margin보다 많이 겹치는지 */
function overlaps(a: Box, b: Box, margin: number): boolean {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > margin && h > margin;
}

/** 요소(자신 포함)가 속한 최상위 레이어 요소 index, 없으면 -1 */
function topLayerOf(record: ScreenRecord, index: number): number {
    let current: RecordedElement | undefined = record.elements[index];
    let guard = 0;
    while (current && guard++ < 512) {
        if (current.topLayer)
            return current.index;
        current = current.parent >= 0 ? record.elements[current.parent] : undefined;
    }
    return -1;
}

/** 화면 하나를 점검한다. */
export function lintScreen(record: ScreenRecord, options: Partial<LintOptions> = {}): LintFinding[] {
    const o = { ...DEFAULT_LINT_OPTIONS, ...options };
    const findings: LintFinding[] = [];
    const push = (finding: Omit<LintFinding, 'id'>) => findings.push({ id: 'l' + (findings.length + 1), ...finding });
    const elements = record.elements.filter(element => !element.masked && !element.unstable);
    const label = (index: number) => describeElement(record.elements[index]!);
    const near = (delta: number) => Math.abs(delta) > o.nearPixels[0] && Math.abs(delta) <= o.nearPixels[1];

    // 잘린 글자: 조상의 overflow 경계에 글자 상자가 걸림
    for (const element of elements) {
        if (element.kind !== 'text' || !element.text || !element.clip)
            continue;
        const { box, clip } = element;
        const outside = box.x < clip.x - 0.5 || box.y < clip.y - 0.5 || box.x + box.w > clip.x + clip.w + 0.5 || box.y + box.h > clip.y + clip.h + 0.5;
        const visible = box.x < clip.x + clip.w && box.y < clip.y + clip.h && box.x + box.w > clip.x && box.y + box.h > clip.y;
        if (outside && visible)
            push({ rule: 'clipped-text', severity: 'warn', element: element.index, related: [], label: label(element.index), message: '글자 상자가 잘림 영역 ' + [clip.x, clip.y, clip.w, clip.h].map(round).join(',') + ' 밖으로 나감', box });
    }

    // 가로 넘침: 문서가 화면보다 넓다(가로 스크롤)
    if (record.document.width > record.environment.viewport.width + 1) {
        const widest = elements.reduce<RecordedElement | null>((best, element) => (!element.clip && element.box.x + element.box.w > record.environment.viewport.width + 1 && (!best || element.box.x + element.box.w > best.box.x + best.box.w) ? element : best), null);
        push({ rule: 'horizontal-overflow', severity: 'warn', element: widest?.index ?? null, related: [], label: widest ? label(widest.index) : '화면', message: '문서 폭 ' + record.document.width + 'px > 화면 폭 ' + record.environment.viewport.width + 'px', ...(widest ? { box: widest.box } : {}) });
    }

    // 가려짐: 글자·조작 요소의 보이는 비율이 낮다. 가린 요소는 그 상자 안 소유 지도에서 가장 많이 나온 다른 요소
    const { ownership } = record;
    for (const element of elements) {
        if ((element.kind !== 'text' && element.kind !== 'control') || element.visibleRatio === null || element.visibleRatio >= o.occludedBelow || element.clip)
            continue;
        const counts = new Map<number, number>();
        const vx = element.box.x - record.document.scrollX;
        const vy = element.box.y - record.document.scrollY;
        for (let row = Math.max(0, Math.floor(vy / ownership.step)); row < Math.min(ownership.rows, Math.ceil((vy + element.box.h) / ownership.step)); row++) {
            for (let col = Math.max(0, Math.floor(vx / ownership.step)); col < Math.min(ownership.cols, Math.ceil((vx + element.box.w) / ownership.step)); col++) {
                const owner = ownership.cells[row * ownership.cols + col] ?? -1;
                // 경계만 맞닿은 이웃(소수점 경계가 픽셀에 맞춰 그려져 칸 중심이 이웃에 걸림)은 가림이 아니다: 실제로 1.5px 넘게 겹쳐야 한다.
                if (owner >= 0 && owner !== element.index && !isAncestor(record, element.index, owner) && !isAncestor(record, owner, element.index) && overlaps(element.box, record.elements[owner]!.box, 1.5))
                    counts.set(owner, (counts.get(owner) ?? 0) + 1);
            }
        }
        const occluder = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
        if (occluder === undefined)
            continue; // 가린 것이 자기 조상·자손뿐이면(둥근 모서리 등) 결함이 아니다
        if (!paintsOver(record.elements[occluder]!))
            continue; // 테두리만 그리는 투명한 판(작업공간 경계 점선 등)은 덮지 않는다
        if (topLayerOf(record, occluder) >= 0 && topLayerOf(record, element.index) !== topLayerOf(record, occluder))
            continue; // 모달·팝오버(최상위 레이어)가 뒤 화면을 가리는 것은 의도된 동작이다
        push({ rule: 'occluded', severity: 'warn', element: element.index, related: [occluder], label: label(element.index), message: '보이는 비율 ' + Math.round(element.visibleRatio * 100) + '%, 가린 요소 ' + label(occluder), box: element.box });
    }

    // 색: 거의 같은 색(드문 쪽을 지목), 기획 토큰 밖 색
    const usage = new Map<string, { color: Rgba; count: number; elements: number[] }>();
    for (const element of elements) {
        for (const { color } of colorsOf(element)) {
            const key = hex(color);
            const entry = usage.get(key) ?? { color, count: 0, elements: [] };
            entry.count++;
            if (entry.elements.length < 20)
                entry.elements.push(element.index);
            usage.set(key, entry);
        }
    }
    const used = [...usage].sort((a, b) => b[1].count - a[1].count);
    // 드문 색마다 가장 가까운 더 흔한 색 하나에만 묶는다(같은 색을 여러 번 보고하지 않음).
    for (let j = 1; j < used.length; j++) {
        const [rareKey, rare] = used[j]!;
        let best: { key: string; count: number; distance: number } | null = null;
        for (let i = 0; i < j; i++) {
            const [commonKey, common] = used[i]!;
            const distance = deltaE(common.color, rare.color);
            if (distance > 0 && distance < o.nearColor && (!best || distance < best.distance))
                best = { key: commonKey, count: common.count, distance };
        }
        if (best)
            push({ rule: 'near-color', severity: 'info', element: rare.elements[0]!, related: rare.elements.slice(1), label: rareKey + ' (' + rare.count + '곳)', message: '자주 쓰는 ' + best.key + '(' + best.count + '곳)와 ΔE ' + round(best.distance) + ' — 같은 색을 의도했는지 확인', box: record.elements[rare.elements[0]!]!.box });
    }
    const palette = o.palette.map(value => parseColors('rgb(' + [1, 3, 5].map(at => parseInt(value.slice(at, at + 2), 16)).join(', ') + ')')[0]!).filter(Boolean);
    if (palette.length > 0) {
        for (const [key, entry] of used) {
            const nearest = Math.min(...palette.map(token => deltaE(token, entry.color)));
            if (nearest > o.offPalette)
                push({ rule: 'off-palette', severity: 'info', element: entry.elements[0]!, related: entry.elements.slice(1), label: key + ' (' + entry.count + '곳)', message: '가장 가까운 색 토큰과 ΔE ' + round(nearest), box: record.elements[entry.elements[0]!]!.box });
        }
    }

    // 형제 단위: 정렬·간격
    const children = new Map<number, RecordedElement[]>();
    for (const element of elements) {
        if (element.clip || element.box.w <= 0 || element.box.h <= 0)
            continue;
        children.set(element.parent, [...(children.get(element.parent) ?? []), element]);
    }
    for (const siblings of children.values()) {
        if (siblings.length < 2 || siblings.length > 60)
            continue;
        // 거의 맞춘 정렬: 같은 선(왼쪽·위·가로 가운데)에 거의 맞았지만 1~3px 어긋난 쌍. 가장 흔한 값을 기준으로 드문 쪽을 지목
        // center: 같은 축의 가운데. 크기가 다른 요소를 가운데로 맞췄으면 왼쪽·위 선이 달라도 어긋남이 아니다.
        const edges: { name: string; of: (box: Box) => number; center?: (box: Box) => number }[] = [
            { name: '왼쪽', of: box => box.x, center: box => box.x + box.w / 2 },
            { name: '위', of: box => box.y, center: box => box.y + box.h / 2 },
            { name: '가로 가운데', of: box => box.x + box.w / 2 },
        ];
        for (const edge of edges) {
            const values = new Map<number, RecordedElement[]>();
            for (const element of siblings) {
                const value = round(edge.of(element.box));
                values.set(value, [...(values.get(value) ?? []), element]);
            }
            const sorted = [...values].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
            for (let i = 0; i < sorted.length; i++) {
                for (let j = i + 1; j < sorted.length; j++) {
                    const [commonValue, commonGroup] = sorted[i]!;
                    const [rareValue, rareGroup] = sorted[j]!;
                    if (commonGroup.length < 2 || rareGroup.length > commonGroup.length || !near(rareValue - commonValue))
                        continue;
                    for (const element of rareGroup) {
                        if (edge.center && commonGroup.some(item => Math.abs(edge.center!(item.box) - edge.center!(element.box)) <= 0.5))
                            continue;
                        push({ rule: 'near-alignment', severity: 'info', element: element.index, related: commonGroup.map(item => item.index).slice(0, 10), label: label(element.index), message: edge.name + ' ' + rareValue + 'px — 형제 ' + commonGroup.length + '개는 ' + commonValue + 'px(' + round(rareValue - commonValue) + 'px 어긋남)', box: element.box });
                    }
                }
            }
        }
        // 간격 불일치: 세로(가로)로 겹치지 않게 쌓인 형제의 간격이 대부분과 1~3px 다름
        for (const axis of ['y', 'x'] as const) {
            const stack = [...siblings].sort((a, b) => a.box[axis] - b.box[axis]);
            const size = axis === 'y' ? 'h' : 'w';
            const gaps: { gap: number; after: RecordedElement; before: RecordedElement }[] = [];
            for (let i = 1; i < stack.length; i++) {
                const previous = stack[i - 1]!;
                const current = stack[i]!;
                const gap = round(current.box[axis] - (previous.box[axis] + previous.box[size]));
                if (gap < 0)
                    break; // 겹치면 쌓인 목록이 아니다
                gaps.push({ gap, after: current, before: previous });
            }
            if (gaps.length < 3 || gaps.length !== stack.length - 1)
                continue;
            const counts = new Map<number, number>();
            for (const { gap } of gaps)
                counts.set(gap, (counts.get(gap) ?? 0) + 1);
            const [mode, modeCount] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
            if (modeCount < 2 || modeCount < gaps.length / 2)
                continue;
            for (const { gap, after, before } of gaps) {
                if (near(gap - mode))
                    push({ rule: 'uneven-spacing', severity: 'info', element: after.index, related: [before.index], label: label(after.index), message: (axis === 'y' ? '위' : '왼쪽') + ' 간격 ' + gap + 'px — 같은 목록의 간격 ' + modeCount + '곳은 ' + mode + 'px', box: after.box });
            }
        }
    }

    // 거의 같은 글자 크기: 많이 쓰는 크기와 1px 이하 차이 나는 드문 크기
    const sizes = new Map<number, number[]>();
    for (const element of elements) {
        if (element.kind !== 'text' || !element.text)
            continue;
        const size = parseFloat(element.style.fontSize);
        if (Number.isFinite(size))
            sizes.set(size, [...(sizes.get(size) ?? []), element.index]);
    }
    const bySize = [...sizes].sort((a, b) => b[1].length - a[1].length);
    for (let i = 0; i < bySize.length; i++) {
        for (let j = i + 1; j < bySize.length; j++) {
            const [common, commonList] = bySize[i]!;
            const [rare, rareList] = bySize[j]!;
            if (Math.abs(rare - common) > 0 && Math.abs(rare - common) <= 1 && rareList.length * 3 <= commonList.length)
                push({ rule: 'near-font-size', severity: 'info', element: rareList[0]!, related: rareList.slice(1, 10), label: rare + 'px (' + rareList.length + '곳)', message: '자주 쓰는 ' + common + 'px(' + commonList.length + '곳)와 ' + round(Math.abs(rare - common)) + 'px 차이', box: record.elements[rareList[0]!]!.box });
        }
    }
    return findings;
}

/** 발견을 비교할 열쇠: 규칙 + 대상 이름 + 메시지의 앞부분(수치 제외) */
function findingKey(finding: LintFinding): string {
    return finding.rule + '|' + finding.label;
}

/** PR 화면의 발견 중 기준 화면에 없던 것을 표시한다. */
export function markNewFindings(head: LintFinding[], base: LintFinding[]): LintFinding[] {
    const known = new Set(base.map(findingKey));
    return head.map(finding => ({ ...finding, isNew: !known.has(findingKey(finding)) }));
}

/** 점검 결과 Markdown 절 */
export function renderLintMarkdown(findings: LintFinding[], title = '디자인 점검'): string {
    const lines = ['### ' + title, ''];
    if (findings.length === 0)
        return [...lines, '발견 없음.', ''].join('\n');
    const count = (pred: (f: LintFinding) => boolean) => findings.filter(pred).length;
    const fresh = findings.some(f => f.isNew !== undefined);
    lines.push('- 결함 ' + count(f => f.severity === 'warn') + ' · 일관성 ' + count(f => f.severity === 'info') + (fresh ? ' · 새로 생김 ' + count(f => f.isNew === true) : ''), '');
    const cell = (value: string) => value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    lines.push('| ID | 규칙 | 대상 | 내용 |' + (fresh ? ' 새로 |' : ''), '| --- | --- | --- | --- |' + (fresh ? ' --- |' : ''));
    const ordered = [...findings].sort((a, b) => Number(b.isNew === true) - Number(a.isNew === true) || (a.severity === b.severity ? 0 : a.severity === 'warn' ? -1 : 1));
    for (const f of ordered)
        lines.push('| ' + f.id + ' | ' + LINT_LABEL[f.rule] + ' | ' + cell(f.label) + ' | ' + cell(f.message) + ' |' + (fresh ? ' ' + (f.isNew ? '새로' : '') + ' |' : ''));
    lines.push('');
    return lines.join('\n');
}
