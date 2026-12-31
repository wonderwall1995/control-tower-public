import type { DesignDocument, DesignFrame, DesignNode } from '../core/index.ts';
import { compareRecords, type Change, type CompareOptions, type CompareResult } from './compare.ts';
import { SCREEN_RECORD_SCHEMA, SCREEN_RECORD_VERSION, type ElementKind, type ElementStyle, type RecordedElement, type ScreenRecord } from './record.ts';

/**
 * 4단계: 기획 화면(Rusty-Design 문서의 프레임)과 이전·PR 화면의 3자 비교.
 * 기획 화면을 화면 구조 기록 형태로 바꿔 같은 비교 엔진을 쓰고, 문서가 아는 속성만 비교한다.
 * 이전→PR 변경을 기획 기준으로 분류한다: 의도함·잘못됨·여전히 다름·기획 밖, 그리고 바뀌지 않았지만 기획과 다른 미반영.
 */

/** 문서가 아는 계산 스타일 항목 */
export const INTENT_STYLE_KEYS: (keyof ElementStyle)[] = ['color', 'backgroundColor', 'fontSize', 'fontWeight', 'borderRadius', 'opacity'];

/** 기획 대비 허용 오차: 기획은 정수 px로 그리므로 반올림·글꼴 차이를 조금 허용한다 */
export const INTENT_COMPARE_OPTIONS: Partial<CompareOptions> = { positionTolerance: 2, sizeTolerance: 2, colorTolerance: 2, opacityTolerance: 0.02, styleKeys: INTENT_STYLE_KEYS };

/** 화면 이름에서 크기 접미사(@1440x960)를 뺀 것 */
export function screenBaseName(name: string): string {
    return name.replace(/@\d+x\d+$/, '');
}

/** 화면 이름과 같은(크기 접미사 무시) 프레임 */
export function findIntentFrame(doc: DesignDocument, screen: string): { pageId: string; frame: DesignFrame } | null {
    for (const exact of [true, false]) {
        for (const page of doc.pages) {
            const frame = page.frames.find(item => exact ? item.name === screen : screenBaseName(item.name) === screenBaseName(screen));
            if (frame)
                return { pageId: page.id, frame };
        }
    }
    return null;
}

function rgb(hex: string): string {
    const value = parseInt(hex.slice(1), 16);
    return 'rgb(' + ((value >> 16) & 255) + ', ' + ((value >> 8) & 255) + ', ' + (value & 255) + ')';
}

/** 노드 이름의 식별자: `@아이디` 또는 `[속성=값]`(3-3 변환 문서의 이름표 형식) */
export function intentIdentifier(name: string): { id: string; attribute?: string } | null {
    const bracket = /\[([\w-]+)=([^\]]+)\]/.exec(name);
    if (bracket)
        return { id: bracket[2]!, ...(bracket[1] !== 'data-testid' ? { attribute: bracket[1]! } : {}) };
    const at = /(?:^|\s)@([\w.:-]+)/.exec(name);
    return at ? { id: at[1]! } : null;
}

const KINDS = new Set<ElementKind>(['text', 'image', 'vector', 'control', 'box']);

/** 3-3 변환 문서의 노드 메모(`<화면>#<index> kind=… box=x,y,w,h loss=… <경로>`)를 공백 토큰으로 읽는다. 정규식 역추적을 피한다. */
export function parseNotes(notes: string): { source?: string; kind?: ElementKind; box?: { x: number; y: number; w: number; h: number }; loss: string[]; path?: string } {
    const result: ReturnType<typeof parseNotes> = { loss: [] };
    const tokens = notes.split(' ').filter(Boolean);
    const first = tokens[0];
    if (first && first.includes('#') && /^\d+$/.test(first.slice(first.lastIndexOf('#') + 1)))
        result.source = first;
    for (const token of tokens.slice(result.source ? 1 : 0)) {
        if (token.startsWith('kind=') && KINDS.has(token.slice(5) as ElementKind))
            result.kind = token.slice(5) as ElementKind;
        else if (token.startsWith('box=')) {
            const values = token.slice(4).split(',').map(Number);
            if (values.length === 4 && values.every(Number.isFinite))
                result.box = { x: values[0]!, y: values[1]!, w: values[2]!, h: values[3]! };
        }
        else if (token.startsWith('loss='))
            result.loss = token.slice(5).split(',').filter(Boolean);
        else if (token.startsWith('body') && result.path === undefined)
            result.path = token;
    }
    return result;
}

const EMPTY_STYLE: ElementStyle = {
    color: '', backgroundColor: '', backgroundImage: '', fontFamily: '', fontSize: '', fontWeight: '', fontStyle: '', lineHeight: '', letterSpacing: '',
    textAlign: '', textDecoration: '', borderWidth: '', borderStyle: '', borderColor: '', borderRadius: '', boxShadow: '', opacity: 1, zIndex: '',
};

/**
 * 프레임을 화면 구조 기록으로. 같은 출처(메모 `<화면>#<index> `)에서 나온 노드는 한 요소로 합친다(3-3 변환 문서의 상자+글자).
 * 손으로 그린 기획은 노드 하나가 요소 하나다. 좌표는 프레임 기준 = 화면 문서 좌표.
 */
export function intentRecord(doc: DesignDocument, pageId: string, frame: DesignFrame, name: string, viewport?: { width: number; height: number }): ScreenRecord {
    const page = doc.pages.find(item => item.id === pageId);
    if (!page)
        throw new Error('기획 문서에 페이지가 없습니다: ' + pageId);
    const groups = new Map<string, DesignNode[]>();
    page.nodes.filter(node => node.frameId === frame.id).forEach((node, index) => {
        const source = parseNotes(node.notes).source ?? 'node:' + index;
        groups.set(source, [...(groups.get(source) ?? []), node]);
    });
    const elements: RecordedElement[] = [];
    for (const [source, nodes] of groups) {
        const text = nodes.find(node => node.kind === 'text');
        const shape = nodes.find(node => node.kind !== 'text') ?? text!;
        const outer = nodes.find(node => node.kind === 'rectangle' || node.kind === 'ellipse') ?? shape;
        const identifier = nodes.map(node => intentIdentifier(node.name)).find(Boolean) ?? null;
        // 3-3 변환 문서의 메모: 원래 종류(자리표시 사각형이 벡터·입력이었는지)·원래 상자(글자 노드 위치는 기준선 보정값)·손실 코드·구조 경로.
        // 손으로 그린 기획은 메모가 없어 노드 값을 쓰고 태그는 모른다('').
        const notes = nodes.map(node => parseNotes(node.notes));
        const noted = notes.map(item => item.kind).find(Boolean);
        const kind: ElementKind = noted ?? (text ? 'text' : shape.kind === 'path' ? 'vector' : 'box');
        const recorded = notes.map(item => item.box).find(Boolean);
        const notedPath = notes.map(item => item.path).find(Boolean);
        const lost = new Set(notes.flatMap(item => item.loss));
        const notedTag = notedPath ? (notedPath.split('>').pop() ?? '').split(':')[0] ?? '' : '';
        const box = recorded ?? { x: outer.x, y: outer.y, w: outer.width, h: outer.height };
        // 변환에서 근사한 값(손실 코드)은 기획 값으로 쓰지 않는다(빈 값 = 모름 → 비교 생략).
        const approximated = (...codes: string[]) => codes.some(code => lost.has(code));
        const style: ElementStyle = { ...EMPTY_STYLE, opacity: approximated('alpha-color') ? 1 : outer.opacity };
        if (text) {
            if (!approximated('alpha-color'))
                style.color = rgb(text.fill);
            if (!approximated('value-clamped'))
                style.fontSize = text.fontSize + 'px';
            style.fontWeight = String(text.fontWeight);
        }
        if ((outer.kind === 'rectangle' || outer.kind === 'ellipse') && !approximated('transparent-fill', 'background-image', 'image-placeholder', 'vector-placeholder', 'control-appearance', 'masked', 'alpha-color')) {
            style.backgroundColor = rgb(outer.fill);
            if (!approximated('radius-mixed')) {
                const radius = outer.kind === 'ellipse' ? '50%' : outer.radius + 'px';
                style.borderRadius = [radius, radius, radius, radius].join(' ');
            }
        }
        elements.push({
            index: elements.length,
            parent: -1,
            tag: notedTag,
            role: '',
            kind,
            testId: identifier?.id ?? null,
            ...(identifier?.attribute ? { testIdAttribute: identifier.attribute } : {}),
            id: null,
            path: notedPath ?? 'intent>' + source,
            text: text ? text.text : '',
            name: (outer.name || shape.name).slice(0, 200),
            box,
            style,
            visibleRatio: null,
            masked: false,
            unstable: false,
        });
    }
    return {
        schema: SCREEN_RECORD_SCHEMA,
        version: SCREEN_RECORD_VERSION,
        name,
        capturedAt: 'intent',
        environment: { userAgent: 'intent', viewport: viewport ?? { width: frame.width, height: frame.height }, devicePixelRatio: 1, url: 'rusty-design:' + frame.name },
        document: { width: frame.width, height: frame.height, scrollX: 0, scrollY: 0 },
        elements,
        ownership: { step: 8, cols: 1, rows: 1, cells: [-1] },
    };
}

export type IntentCategory = 'intended' | 'regressed' | 'still-off' | 'outside-intent' | 'not-applied';

export const INTENT_LABEL: Record<IntentCategory, string> = {
    intended: '의도함',
    regressed: '잘못됨',
    'still-off': '여전히 다름',
    'outside-intent': '기획 밖',
    'not-applied': '미반영',
};

export interface IntentItem {
    /** 기획 대비 항목 ID(i1, i2…). 회귀 변경 ID와 겹치지 않는다 */
    id: string;
    category: IntentCategory;
    /** 이전→PR 변경(미반영이면 기획→PR 차이) */
    change: Change;
    /** 기획 화면 쪽 요소 이름(짝이 있을 때) */
    intent?: string;
    /** 기획 값(차이가 있을 때) */
    expected?: string | number;
    /** 표시할 상자(문서 좌표): PR 화면 요소, 삭제면 이전 화면 요소, 구현에 없으면 기획 요소 */
    box?: { side: 'after' | 'before' | 'intent'; x: number; y: number; w: number; h: number };
}

export interface IntentResult {
    name: string;
    frame: string;
    /** 기획 요소 중 PR 화면에서 짝을 찾은 비율 */
    coverage: number;
    summary: Record<IntentCategory, number>;
    items: IntentItem[];
    /** 기획 → PR 비교 원본(디버그용) */
    drift: CompareResult;
}

/** 변경을 같은 요소·같은 속성끼리 비교할 열쇠 */
function aspect(change: Change): string {
    return change.type + (change.property ? ':' + change.property : '');
}

/** 이전·PR 비교 결과에 기획 화면을 더해 변경을 분류한다. */
export function classifyAgainstIntent(regression: CompareResult, base: ScreenRecord, head: ScreenRecord, intent: ScreenRecord, frameName: string): IntentResult {
    const drift = compareRecords(intent, head, INTENT_COMPARE_OPTIONS);
    const baseDrift = compareRecords(intent, base, INTENT_COMPARE_OPTIONS);
    const intentOfHead = new Map(drift.pairs.map(pair => [pair.after, pair.before]));
    const intentOfBase = new Map(baseDrift.pairs.map(pair => [pair.after, pair.before]));
    const driftAt = (changes: Change[]) => {
        const map = new Map<string, Change>();
        for (const change of changes)
            if (change.after !== null && change.severity === 'change')
                map.set(change.after + '|' + aspect(change), change);
        return map;
    };
    const headDrift = driftAt(drift.changes);
    const baseDriftAt = driftAt(baseDrift.changes);
    const label = (index: number | undefined) => index === undefined ? undefined : intent.elements[index]?.name ?? intent.elements[index]?.path;

    const items: IntentItem[] = [];
    const explained = new Set<string>();
    const boxOf = (side: 'after' | 'before' | 'intent', index: number | null | undefined): IntentItem['box'] => {
        const element = index === null || index === undefined ? undefined : (side === 'after' ? head : side === 'before' ? base : intent).elements[index];
        return element ? { side, ...element.box } : undefined;
    };
    const push = (item: Omit<IntentItem, 'id' | 'box'>, box: IntentItem['box']) => items.push({ id: 'i' + (items.length + 1), ...item, ...(box ? { box } : {}) });
    for (const change of regression.changes) {
        if (change.severity !== 'change' || change.type === 'uncertain-match')
            continue;
        if (change.type === 'removed') {
            const intentIndex = intentOfBase.get(change.before!);
            push({ category: intentIndex === undefined ? 'outside-intent' : 'regressed', change, ...(intentIndex !== undefined ? { intent: label(intentIndex)! } : {}) }, boxOf('before', change.before));
            continue;
        }
        const headIndex = change.after!;
        const intentIndex = intentOfHead.get(headIndex);
        if (intentIndex === undefined) {
            push({ category: 'outside-intent', change }, boxOf('after', headIndex));
            continue;
        }
        const key = headIndex + '|' + aspect(change);
        explained.add(key);
        const off = headDrift.get(key);
        if (change.type === 'added' || !off) {
            push({ category: 'intended', change, intent: label(intentIndex)! }, boxOf('after', headIndex));
            continue;
        }
        // '잘못됨'은 이전 화면이 기획과 짝을 이루고 그 속성이 기획과 맞았을 때만. 짝이 없던 이전 화면은 맞았다고 볼 수 없다.
        const baseIndex = change.before;
        const wasOff = baseIndex === null || !intentOfBase.has(baseIndex) || baseDriftAt.has(baseIndex + '|' + aspect(change));
        push({ category: wasOff ? 'still-off' : 'regressed', change, intent: label(intentIndex)!, ...(off.from !== undefined ? { expected: off.from } : {}) }, boxOf('after', headIndex));
    }
    // 바뀌지 않았는데 기획과 다른 것, 기획에는 있는데 구현에 없는 것 → 미반영
    for (const change of drift.changes) {
        if (change.severity !== 'change' || change.type === 'added' || change.type === 'uncertain-match')
            continue;
        if (change.type === 'removed') {
            const missingInBase = !baseDrift.pairs.some(pair => pair.before === change.before);
            if (missingInBase)
                push({ category: 'not-applied', change, intent: label(change.before!)! }, boxOf('intent', change.before));
            continue;
        }
        const key = change.after! + '|' + aspect(change);
        if (!explained.has(key))
            push({ category: 'not-applied', change, intent: label(change.before ?? undefined)!, ...(change.from !== undefined ? { expected: change.from } : {}) }, boxOf('after', change.after));
    }
    const summary: Record<IntentCategory, number> = { intended: 0, regressed: 0, 'still-off': 0, 'outside-intent': 0, 'not-applied': 0 };
    for (const item of items)
        summary[item.category]++;
    return {
        name: head.name,
        frame: frameName,
        coverage: intent.elements.length === 0 ? 0 : Math.round((drift.pairs.length / intent.elements.length) * 1000) / 1000,
        summary,
        items,
        drift,
    };
}

/** 기획 대비 Markdown 절 */
export function renderIntentMarkdown(result: Omit<IntentResult, 'drift'>): string {
    const s = result.summary;
    const lines = ['### 기획 대비 (' + result.frame + ')', '', '- 기획 요소 짝 비율 ' + Math.round(result.coverage * 100) + '% · 의도함 ' + s.intended + ' · 잘못됨 ' + s.regressed + ' · 여전히 다름 ' + s['still-off'] + ' · 미반영 ' + s['not-applied'] + ' · 기획 밖 ' + s['outside-intent'], ''];
    const order: IntentCategory[] = ['regressed', 'not-applied', 'still-off', 'intended', 'outside-intent'];
    const cell = (value: string | number | undefined) => value === undefined ? '' : String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const shown = order.flatMap(category => result.items.filter(item => item.category === category && category !== 'outside-intent'));
    if (shown.length > 0) {
        lines.push('| 분류 | 요소 | 차이 | 이전/PR | 기획 |', '| --- | --- | --- | --- | --- |');
        for (const item of shown) {
            const c = item.change;
            lines.push('| ' + INTENT_LABEL[item.category] + ' | ' + cell(c.label) + ' | ' + cell(c.type + (c.property ? ' ' + c.property : '')) + ' | ' + cell((c.from ?? '') + ' → ' + (c.to ?? '')) + ' | ' + cell(item.expected ?? item.intent) + ' |');
        }
        lines.push('');
    }
    if (s['outside-intent'] > 0)
        lines.push('기획에 없는 요소의 변경 ' + s['outside-intent'] + '건은 회귀 표를 참고한다.', '');
    return lines.join('\n');
}
