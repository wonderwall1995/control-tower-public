import type { Box, RecordedElement } from './record.ts';

/** 두 화면의 같은 요소를 잇는 짝. */
export interface ElementPair {
    before: number;
    after: number;
    /** 신뢰도 0~1 */
    confidence: number;
    via: 'testId' | 'id' | 'features';
    /** 왜 이 짝을 맺었는지. 디버그용 */
    reason: MatchReason;
}

/** 요소 특징값 점수의 항목별 기여(가중치 반영 전 0~1) */
export interface FeatureParts {
    text: number;
    path: number;
    roleTag: number;
    overlap: number;
    size: number;
}

export interface MatchReason {
    /** testId·id로 맺었으면 그 값 */
    key?: string;
    /** 특징값으로 맺었으면 점수와 항목별 값 */
    score?: number;
    parts?: FeatureParts;
    /** 같은 요소를 두고 경쟁한 차점 후보(이전 화면 기준 또는 PR 화면 기준 중 높은 쪽). 없으면 null */
    runnerUp?: { side: 'before' | 'after'; index: number; score: number } | null;
}

/** 짝이 없는 요소에 대한 설명: 가장 가까웠던 상대와 점수(문턱 미만 또는 상대가 이미 다른 짝) */
export interface UnmatchedReason {
    index: number;
    best: { index: number; score: number; taken: boolean } | null;
}

export interface MatchResult {
    pairs: ElementPair[];
    removed: number[];
    added: number[];
    /** 삭제·추가로 본 요소마다 가장 가까웠던 상대 */
    unmatched: { removed: UnmatchedReason[]; added: UnmatchedReason[] };
}

export const MIN_FEATURE_SCORE = 0.45;

function uniqueBy(elements: RecordedElement[], key: (element: RecordedElement) => string | null): Map<string, number> {
    const seen = new Map<string, number>();
    const duplicated = new Set<string>();
    for (const element of elements) {
        const value = key(element);
        if (!value)
            continue;
        if (seen.has(value))
            duplicated.add(value);
        seen.set(value, element.index);
    }
    for (const value of duplicated)
        seen.delete(value);
    return seen;
}

function bigrams(text: string): Map<string, number> {
    const result = new Map<string, number>();
    for (let index = 0; index < text.length - 1; index++) {
        const gram = text.slice(index, index + 2);
        result.set(gram, (result.get(gram) ?? 0) + 1);
    }
    return result;
}

/** 텍스트 유사도(바이그램 Dice) 0~1 */
export function textSimilarity(a: string, b: string): number {
    if (a === b)
        return 1;
    if (a.length < 2 || b.length < 2)
        return 0;
    const left = bigrams(a);
    const right = bigrams(b);
    let common = 0;
    for (const [gram, count] of left)
        common += Math.min(count, right.get(gram) ?? 0);
    return (2 * common) / (a.length - 1 + b.length - 1);
}

/** 구조 경로의 공통 앞부분 비율 0~1 */
export function pathSimilarity(a: string, b: string): number {
    if (a === b)
        return 1;
    const left = a.split('>');
    const right = b.split('>');
    let common = 0;
    while (common < left.length && common < right.length && left[common] === right[common])
        common++;
    return common / Math.max(left.length, right.length);
}

function overlap(a: Box, b: Box): number {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (w <= 0 || h <= 0)
        return 0;
    const shared = w * h;
    return shared / (a.w * a.h + b.w * b.h - shared);
}

function sizeSimilarity(a: Box, b: Box): number {
    const ratio = (x: number, y: number) => (Math.max(x, y) === 0 ? 1 : Math.min(x, y) / Math.max(x, y));
    return (ratio(a.w, b.w) + ratio(a.h, b.h)) / 2;
}

/** 화면에 보이는 글자: text-transform을 적용한 텍스트(비교 제외면 null). 기획 화면은 이미 보이는 글자다. */
export function displayText(element: RecordedElement): string | null {
    if (element.text === null)
        return null;
    const mode = element.style.textTransform;
    if (mode === 'uppercase')
        return element.text.toUpperCase();
    if (mode === 'lowercase')
        return element.text.toLowerCase();
    if (mode === 'capitalize')
        return element.text.replace(/(^|\s)(\S)/g, (_, space: string, letter: string) => space + letter.toUpperCase());
    return element.text;
}

/** 낱말로 읽히는 식별자 조각: 소문자·카멜 낱말(끝 번호 2자리까지), 대문자 약어, 짧은 번호(목록 순번) */
function isWord(part: string): boolean {
    if (/^[A-Z]{2,}$/.test(part) || /^\d{1,3}$/.test(part))
        return true;
    return /^[A-Z]?[a-z]{2}/.test(part) && part.replace(/\d{0,2}$/, '').split(/(?=[A-Z])/).every(chunk => /^[A-Z]?[a-z]+$/.test(chunk));
}

/**
 * 식별자에서 실행마다 바뀌는 임의 값(DB id·UUID 등)을 *로 바꾼 틀. bankaccount-list-item-PYENNju_Z → bankaccount-list-item-*
 * shortcut: 글자 모양으로 추정한다. 소문자로만 된 임의 값은 놓친다. 그런 앱이 나오면 무시할 규칙을 설정으로 받는다.
 */
export function stableId(id: string): string {
    const parts = id.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '0x0').split(/[-_:.]/);
    const result: string[] = [];
    for (const part of parts) {
        const last = result.at(-1);
        if (!isWord(part) && (part.length > 2 || last === '*')) {
            if (last !== '*')
                result.push('*');
        }
        else
            result.push(part);
    }
    return result.join('-');
}

/** 요소 특징값의 항목별 값. 종류가 다르거나 식별자가 서로 다르면 null */
export function featureParts(a: RecordedElement, b: RecordedElement): FeatureParts | null {
    if (a.kind !== b.kind)
        return null;
    // 양쪽 모두 식별자가 있는데 다르면 다른 요소다(자기 검사에서 다른 UI ID끼리 짝지어지던 문제).
    // 임의 값만 다른 식별자(같은 계좌 행이 DB마다 다른 id)는 글자·위치 등 특징값으로 짝을 정한다.
    if (a.testId && b.testId && (stableId(a.testId) !== stableId(b.testId) || (a.testIdAttribute ?? '') !== (b.testIdAttribute ?? '')))
        return null;
    // 텍스트가 없으면 접근성 이름(아이콘 버튼 등)을 대신 쓴다. 비교 제외(null)는 그대로 중립.
    const left = a.text === null ? null : displayText(a) || a.name || '';
    const right = b.text === null ? null : displayText(b) || b.name || '';
    let text: number;
    if (left === null || right === null)
        text = 0.15 / 0.35;
    else if (left === right)
        text = left ? 1 : 0.15 / 0.35;
    else
        text = (0.2 / 0.35) * textSimilarity(left, right);
    // 태그를 모르는 쪽(기획 화면)이 있으면 역할·태그는 판단 보류(0.5)
    const roleTag = !a.tag || !b.tag ? 0.5 : a.role === b.role && a.tag === b.tag ? 1 : 0;
    return { text, path: pathSimilarity(a.path, b.path), roleTag, overlap: overlap(a.box, b.box), size: sizeSimilarity(a.box, b.box) };
}

const WEIGHTS: FeatureParts = { text: 0.35, path: 0.25, roleTag: 0.1, overlap: 0.15, size: 0.1 };

function scoreOf(parts: FeatureParts | null): number {
    if (!parts)
        return 0;
    const sum = (Object.keys(WEIGHTS) as (keyof FeatureParts)[]).reduce((total, key) => total + WEIGHTS[key] * parts[key], 0);
    return Math.min(1, sum / 0.95);
}

/** 요소 특징값 점수 0~1. 종류가 다르면 0. */
export function featureScore(a: RecordedElement, b: RecordedElement): number {
    return scoreOf(featureParts(a, b));
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** 이전 화면과 PR 화면의 요소를 짝짓는다: 테스트 식별자 → id → 요소 특징값. */
export function matchElements(before: RecordedElement[], after: RecordedElement[]): MatchResult {
    const pairs: ElementPair[] = [];
    const usedBefore = new Set<number>();
    const usedAfter = new Set<number>();
    const take = (b: number, a: number, confidence: number, via: ElementPair['via'], reason: MatchReason) => {
        pairs.push({ before: b, after: a, confidence, via, reason });
        usedBefore.add(b);
        usedAfter.add(a);
    };
    for (const [via, key] of [['testId', (e: RecordedElement) => e.testId], ['id', (e: RecordedElement) => e.id]] as const) {
        const left = uniqueBy(before.filter(e => !usedBefore.has(e.index)), key);
        const right = uniqueBy(after.filter(e => !usedAfter.has(e.index)), key);
        for (const [value, b] of left) {
            const a = right.get(value);
            if (a !== undefined)
                take(b, a, 1, via, { key: value });
        }
    }
    const candidates: { b: number; a: number; score: number; parts: FeatureParts }[] = [];
    // 요소마다 가장 가까운 상대(문턱과 무관). 짝이 없을 때의 설명에 쓴다.
    const bestOfBefore = new Map<number, { index: number; score: number }>();
    const bestOfAfter = new Map<number, { index: number; score: number }>();
    const restAfter = after.filter(e => !usedAfter.has(e.index));
    for (const left of before) {
        if (usedBefore.has(left.index))
            continue;
        for (const right of restAfter) {
            const parts = featureParts(left, right);
            const score = scoreOf(parts);
            if (score <= 0 || !parts)
                continue;
            if (score > (bestOfBefore.get(left.index)?.score ?? 0))
                bestOfBefore.set(left.index, { index: right.index, score });
            if (score > (bestOfAfter.get(right.index)?.score ?? 0))
                bestOfAfter.set(right.index, { index: left.index, score });
            if (score >= MIN_FEATURE_SCORE)
                candidates.push({ b: left.index, a: right.index, score, parts });
        }
    }
    candidates.sort((x, y) => y.score - x.score || x.b - y.b || x.a - y.a);
    const chosen: typeof candidates = [];
    for (const candidate of candidates) {
        if (!usedBefore.has(candidate.b) && !usedAfter.has(candidate.a)) {
            usedBefore.add(candidate.b);
            usedAfter.add(candidate.a);
            chosen.push(candidate);
        }
    }
    for (const { b, a } of chosen) {
        usedBefore.delete(b);
        usedAfter.delete(a);
    }
    for (const { b, a, score, parts } of chosen) {
        let runnerUp: MatchReason['runnerUp'] = null;
        for (const other of candidates) {
            if (other.b === b && other.a !== a && (!runnerUp || other.score > runnerUp.score))
                runnerUp = { side: 'after', index: other.a, score: round3(other.score) };
            else if (other.a === a && other.b !== b && (!runnerUp || other.score > runnerUp.score))
                runnerUp = { side: 'before', index: other.b, score: round3(other.score) };
        }
        const rounded: FeatureParts = { text: round3(parts.text), path: round3(parts.path), roleTag: parts.roleTag, overlap: round3(parts.overlap), size: round3(parts.size) };
        take(b, a, round3(score), 'features', { score: round3(score), parts: rounded, runnerUp });
    }
    pairs.sort((x, y) => x.before - y.before);
    const explain = (index: number, best: Map<number, { index: number; score: number }>, used: Set<number>): UnmatchedReason => {
        const found = best.get(index);
        return { index, best: found ? { index: found.index, score: round3(found.score), taken: used.has(found.index) } : null };
    };
    const removed = before.filter(e => !usedBefore.has(e.index)).map(e => e.index);
    const added = after.filter(e => !usedAfter.has(e.index)).map(e => e.index);
    return {
        pairs,
        removed,
        added,
        unmatched: { removed: removed.map(index => explain(index, bestOfBefore, usedAfter)), added: added.map(index => explain(index, bestOfAfter, usedBefore)) },
    };
}
