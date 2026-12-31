import { colorDistance } from './color.ts';
import { MIN_FEATURE_SCORE, displayText, matchElements, type ElementPair, type UnmatchedReason } from './match.ts';
import type { ElementStyle, RecordedElement, ScreenRecord } from './record.ts';

export type ChangeType = 'added' | 'removed' | 'moved' | 'resized' | 'style' | 'text' | 'visibility' | 'uncertain-match' | 'pixel';
/** change: 디자인이 달라짐, minor: 약한 차이(흔들림·숫자만·부모와 함께 이동·짝 불확실 등) */
export type Severity = 'change' | 'minor';

export interface Change {
    /** 한 결과 안에서 고유한 변경 ID(c1, c2…). 화면 이름과 합쳐 추적 ID가 된다: <화면>#<id> */
    id: string;
    type: ChangeType;
    severity: Severity;
    /** 이전 화면 요소 index */
    before: number | null;
    /** PR 화면 요소 index */
    after: number | null;
    label: string;
    property?: string;
    from?: string | number;
    to?: string | number;
    /** 색 ΔE·px 이동량 등 */
    delta?: number;
    confidence?: number;
    note?: string;
    /** 어떤 판정 규칙·허용 오차로 차이가 되었는지 */
    rule?: string;
    /** 요소가 속한 화면 영역(가장 가까운 landmark 조상). 없으면 '페이지' */
    region?: string;
}

export interface CompareOptions {
    positionTolerance: number;
    sizeTolerance: number;
    colorTolerance: number;
    opacityTolerance: number;
    visibilityTolerance: number;
    uncertainConfidence: number;
    /** 비교할 계산 스타일 항목. 없으면 전부(기획 화면처럼 일부만 아는 기록과 비교할 때 제한) */
    styleKeys?: (keyof ElementStyle)[];
}

export const DEFAULT_COMPARE_OPTIONS: CompareOptions = {
    positionTolerance: 1,
    sizeTolerance: 1,
    colorTolerance: 1,
    opacityTolerance: 0.01,
    visibilityTolerance: 0.1,
    uncertainConfidence: 0.75,
};

export interface CompareResult {
    name: string;
    before: { capturedAt: string; url: string; devicePixelRatio?: number };
    after: { capturedAt: string; url: string; devicePixelRatio?: number };
    /** false면 화면 크기가 달라 요소 비교를 하지 않았다 */
    comparable: boolean;
    environmentIssues: string[];
    summary: { changes: number; minor: number; added: number; removed: number; matched: number; uncertain: number };
    pairs: ElementPair[];
    /** 짝이 없던 요소의 가장 가까운 상대 */
    unmatched: { removed: UnmatchedReason[]; added: UnmatchedReason[] };
    changes: Change[];
    /** 변경에 등장한 요소의 원본 기록(index → 요소). 리포트만으로 근거를 따라가기 위함 */
    elements: { before: Record<number, RecordedElement>; after: Record<number, RecordedElement> };
    /** 스크린샷 픽셀 비교를 붙였을 때만 있다(attachPixelResult) */
    pixels?: { comparable: boolean; diffPixels: number; ratio: number; unownedArea: number; issues: string[] };
}

const MIN_SCORE_TEXT = String(MIN_FEATURE_SCORE);
const COLOR_KEYS = new Set<keyof ElementStyle>(['color', 'backgroundColor', 'borderColor']);
const STYLE_KEYS: (keyof ElementStyle)[] = ['color', 'backgroundColor', 'backgroundImage', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textDecoration', 'borderWidth', 'borderStyle', 'borderColor', 'borderRadius', 'boxShadow', 'opacity', 'zIndex', 'textTransform'];

/** 리포트에 쓰는 요소 이름 */
export function describeElement(element: RecordedElement): string {
    if (element.testId)
        return '[' + (element.testIdAttribute ?? 'data-testid') + '=' + element.testId + ']';
    if (element.id)
        return '#' + element.id;
    const shown = element.text || element.name;
    const text = shown ? ' "' + (shown.length > 24 ? shown.slice(0, 24) + '…' : shown) + '"' : '';
    return (element.role || element.tag) + text + ' (' + element.path + ')';
}

function environmentIssues(before: ScreenRecord, after: ScreenRecord): { comparable: boolean; issues: string[] } {
    const issues: string[] = [];
    const b = before.environment;
    const a = after.environment;
    const sameViewport = b.viewport.width === a.viewport.width && b.viewport.height === a.viewport.height;
    if (!sameViewport)
        issues.push('화면 크기가 다릅니다: ' + b.viewport.width + '×' + b.viewport.height + ' → ' + a.viewport.width + '×' + a.viewport.height + '. 요소 비교를 하지 않습니다.');
    if (b.devicePixelRatio !== a.devicePixelRatio)
        issues.push('화면 배율이 다릅니다: ' + b.devicePixelRatio + ' → ' + a.devicePixelRatio);
    if (b.userAgent !== a.userAgent)
        issues.push('브라우저가 다릅니다. 글꼴 렌더링 차이가 섞일 수 있습니다.');
    return { comparable: sameViewport, issues };
}

/** 네 변 모두 두께 0이거나 none·hidden이면 테두리가 그려지지 않는다 */
function noBorder(style: ElementStyle): boolean {
    const widths = style.borderWidth.split(' ').map(parseFloat);
    const styles = style.borderStyle.split(' ');
    return widths.every((width, index) => !(width > 0) || ['none', 'hidden'].includes(styles[index] ?? styles[0] ?? 'none'));
}

const LANDMARKS = new Set(['banner', 'navigation', 'main', 'complementary', 'contentinfo', 'dialog', 'toolbar', 'region', 'form', 'search']);

/** 요소(자신 포함)의 가장 가까운 landmark 조상 이름. 리포트를 영역별로 묶는 데 쓴다. */
export function regionOf(record: ScreenRecord, index: number): string {
    let current: RecordedElement | undefined = record.elements[index];
    let guard = 0;
    while (current && guard++ < 512) {
        if (LANDMARKS.has(current.role))
            // 식별자가 있으면 역할이 바뀌어도 같은 영역으로 묶는다.
            return current.testId ? describeElement(current) : current.role + (current.name ? ' "' + current.name + '"' : '');
        current = current.parent >= 0 ? record.elements[current.parent] : undefined;
    }
    return '페이지';
}

/** 숫자만 다른 텍스트인지 */
function digitsOnly(a: string, b: string): boolean {
    return a.replace(/\d+/g, '0') === b.replace(/\d+/g, '0');
}

/** 이전 화면과 PR 화면을 비교한다. */
export function compareRecords(before: ScreenRecord, after: ScreenRecord, options: Partial<CompareOptions> = {}): CompareResult {
    const o = { ...DEFAULT_COMPARE_OPTIONS, ...options };
    const env = environmentIssues(before, after);
    const result: CompareResult = {
        name: after.name,
        before: { capturedAt: before.capturedAt, url: before.environment.url, devicePixelRatio: before.environment.devicePixelRatio },
        after: { capturedAt: after.capturedAt, url: after.environment.url, devicePixelRatio: after.environment.devicePixelRatio },
        comparable: env.comparable,
        environmentIssues: env.issues,
        summary: { changes: 0, minor: 0, added: 0, removed: 0, matched: 0, uncertain: 0 },
        pairs: [],
        unmatched: { removed: [], added: [] },
        changes: [],
        elements: { before: {}, after: {} },
    };
    if (!env.comparable)
        return result;
    const match = matchElements(before.elements, after.elements);
    result.pairs = match.pairs;
    result.unmatched = match.unmatched;
    const pairOfBefore = new Map(match.pairs.map(pair => [pair.before, pair]));
    const changes = result.changes;
    const push = (change: Omit<Change, 'id'>) => { changes.push({ id: 'c' + (changes.length + 1), ...change }); };

    const noPair = (reason: UnmatchedReason | undefined, other: 'PR' | '이전') => {
        const best = reason?.best;
        if (!best)
            return '짝 없음: ' + other + ' 화면에 같은 종류·식별자의 요소 없음';
        return '짝 없음: 가장 가까운 ' + other + ' #' + best.index + ' 특징값 ' + best.score + (best.taken ? ' (이미 다른 짝)' : ' < ' + MIN_SCORE_TEXT);
    };
    const removedReason = new Map(match.unmatched.removed.map(item => [item.index, item]));
    const addedReason = new Map(match.unmatched.added.map(item => [item.index, item]));
    for (const index of match.removed) {
        const element = before.elements[index]!;
        push({ type: 'removed', severity: element.unstable ? 'minor' : 'change', before: index, after: null, label: describeElement(element), rule: noPair(removedReason.get(index), 'PR'), ...(element.unstable ? { note: '흔들리는 요소' } : {}) });
    }
    for (const index of match.added) {
        const element = after.elements[index]!;
        push({ type: 'added', severity: element.unstable ? 'minor' : 'change', before: null, after: index, label: describeElement(element), rule: noPair(addedReason.get(index), '이전'), ...(element.unstable ? { note: '흔들리는 요소' } : {}) });
    }
    const shift = (pair: ElementPair) => {
        const b = before.elements[pair.before]!.box;
        const a = after.elements[pair.after]!.box;
        return { dx: a.x - b.x, dy: a.y - b.y };
    };
    for (const pair of match.pairs) {
        const b = before.elements[pair.before]!;
        const a = after.elements[pair.after]!;
        const label = describeElement(a);
        const unstable = b.unstable || a.unstable;
        // 비교 제외(mask) 요소는 내용에 따라 크기·위치도 바뀐다(날짜의 글자 폭 등).
        const masked = b.masked || a.masked;
        const severity = (base: Severity): Severity => (unstable || masked ? 'minor' : base);
        const note = masked ? '비교 제외 영역' : unstable ? '흔들리는 요소' : undefined;
        const base = { before: pair.before, after: pair.after, label, ...(note ? { note } : {}) };
        if (pair.confidence < o.uncertainConfidence)
            push({ ...base, type: 'uncertain-match', severity: 'minor', confidence: pair.confidence, rule: 'confidence < ' + o.uncertainConfidence });
        const { dx, dy } = shift(pair);
        if (Math.abs(dx) > o.positionTolerance || Math.abs(dy) > o.positionTolerance) {
            const parentPair = b.parent >= 0 ? pairOfBefore.get(b.parent) : undefined;
            const parentShift = parentPair ? shift(parentPair) : null;
            const withParent = parentShift !== null && Math.abs(parentShift.dx - dx) <= o.positionTolerance && Math.abs(parentShift.dy - dy) <= o.positionTolerance;
            push({ ...base, type: 'moved', severity: withParent ? 'minor' : severity('change'), from: b.box.x + ',' + b.box.y, to: a.box.x + ',' + a.box.y, delta: Math.round(Math.hypot(dx, dy) * 100) / 100, rule: '|dx|·|dy| > ' + o.positionTolerance + 'px', ...(withParent ? { note: '부모와 함께 이동' } : {}) });
        }
        if (Math.abs(a.box.w - b.box.w) > o.sizeTolerance || Math.abs(a.box.h - b.box.h) > o.sizeTolerance)
            push({ ...base, type: 'resized', severity: severity('change'), from: b.box.w + '×' + b.box.h, to: a.box.w + '×' + a.box.h, rule: '|dw|·|dh| > ' + o.sizeTolerance + 'px' });
        for (const key of o.styleKeys ?? STYLE_KEYS) {
            const from = b.style[key];
            const to = a.style[key];
            // 이전 수집기로 찍은 기록에는 없는 항목(textTransform 등)이나 모르는 값(기획 화면의 빈 값)은 비교하지 않는다.
            if (from === to || from === undefined || to === undefined || from === '' || to === '')
                continue;
            // 그려지지 않는 테두리의 색은 화면에 보이지 않는다.
            if (key === 'borderColor' && noBorder(b.style) && noBorder(a.style))
                continue;
            if (key === 'opacity') {
                const delta = Math.abs(Number(to) - Number(from));
                if (delta > o.opacityTolerance)
                    push({ ...base, type: 'style', severity: severity('change'), property: key, from, to, delta: Math.round(delta * 1000) / 1000, rule: 'Δopacity > ' + o.opacityTolerance });
                continue;
            }
            if (COLOR_KEYS.has(key)) {
                const distance = colorDistance(String(from), String(to));
                if (distance !== null) {
                    if (distance > o.colorTolerance)
                        push({ ...base, type: 'style', severity: severity('change'), property: key, from, to, delta: Math.round(distance * 100) / 100, rule: 'ΔE > ' + o.colorTolerance });
                    continue;
                }
            }
            push({ ...base, type: 'style', severity: severity(key === 'zIndex' ? 'minor' : 'change'), property: key, from, to, rule: key === 'zIndex' ? 'zIndex 값 변화(칠 순서는 가림으로 판정)' : '계산 스타일 문자열 다름' });
        }
        // 글자는 화면에 보이는 형태(text-transform 적용)로 비교한다.
        const textBefore = displayText(b);
        const textAfter = displayText(a);
        const shownBefore = textBefore === null ? null : textBefore || b.name || '';
        const shownAfter = textAfter === null ? null : textAfter || a.name || '';
        if (textBefore !== null && textAfter !== null && textBefore !== textAfter && shownBefore && shownBefore === shownAfter)
            push({ ...base, type: 'text', severity: 'minor', from: textBefore, to: textAfter, rule: '보이는 글자 다름, 접근성 이름 같음', note: '표현 변경(글자 ↔ 아이콘)' });
        else if (textBefore !== null && textAfter !== null && textBefore !== textAfter)
            push({ ...base, type: 'text', severity: digitsOnly(textBefore, textAfter) ? 'minor' : severity('change'), from: textBefore, to: textAfter, rule: '텍스트 다름', ...(digitsOnly(textBefore, textAfter) ? { note: '숫자만 다름' } : {}) });
        if (b.visibleRatio !== null && a.visibleRatio !== null && Math.abs(a.visibleRatio - b.visibleRatio) >= o.visibilityTolerance)
            push({ ...base, type: 'visibility', severity: severity('change'), from: b.visibleRatio, to: a.visibleRatio, note: a.visibleRatio < b.visibleRatio ? '더 가려짐' : '덜 가려짐', rule: '|Δ보이는 비율| ≥ ' + o.visibilityTolerance });
    }
    for (const change of changes) {
        change.region = change.after !== null ? regionOf(after, change.after) : regionOf(before, change.before!);
        if (change.before !== null)
            result.elements.before[change.before] = before.elements[change.before]!;
        if (change.after !== null)
            result.elements.after[change.after] = after.elements[change.after]!;
    }
    result.summary = {
        changes: changes.filter(c => c.severity === 'change').length,
        minor: changes.filter(c => c.severity === 'minor').length,
        added: match.added.length,
        removed: match.removed.length,
        matched: match.pairs.length,
        uncertain: match.pairs.filter(p => p.confidence < o.uncertainConfidence).length,
    };
    return result;
}
