import { describeElement, regionOf, type Change, type CompareResult } from './compare.ts';
import type { ElementPair } from './match.ts';
import type { ScreenRecord } from './record.ts';

/**
 * 스크린샷 픽셀 비교(보조 지표). 화면 구조 기록이 주력이고, 이 비교는
 * 기록에 잡히지 않는 차이(이미지 내용·canvas·글꼴 렌더링 등)를 찾아 요소에 돌려 붙인다.
 * PNG 해석은 하지 않는다. Node에서는 '../compare/png.ts'의 readPng를 쓴다.
 */

/** 8비트 RGBA 이미지. data 길이는 width × height × 4 */
export interface RgbaImage {
    width: number;
    height: number;
    data: Uint8Array;
}

/** 차이 이미지를 그릴 빈 RGBA 버퍼 */
export function createImage(width: number, height: number): RgbaImage {
    return { width, height, data: new Uint8Array(width * height * 4) };
}

/**
 * 문서 좌표 CSS px 상자를 기기 픽셀로 바꿔 이미지에서 잘라 낸다(여백 포함, 이미지 밖은 잘림).
 * 증거 조각용. 상자가 이미지와 겹치지 않으면 null.
 */
export function cropImage(image: RgbaImage, box: { x: number; y: number; w: number; h: number }, devicePixelRatio = 1, padding = 8, maxSide = 1600): RgbaImage | null {
    const x0 = Math.max(0, Math.floor((box.x - padding) * devicePixelRatio));
    const y0 = Math.max(0, Math.floor((box.y - padding) * devicePixelRatio));
    const x1 = Math.min(image.width, Math.ceil((box.x + box.w + padding) * devicePixelRatio), x0 + maxSide);
    const y1 = Math.min(image.height, Math.ceil((box.y + box.h + padding) * devicePixelRatio), y0 + maxSide);
    if (x1 <= x0 || y1 <= y0)
        return null;
    const out = createImage(x1 - x0, y1 - y0);
    for (let y = y0; y < y1; y++)
        out.data.set(image.data.subarray((y * image.width + x0) * 4, (y * image.width + x1) * 4), (y - y0) * out.width * 4);
    return out;
}

export interface PixelCompareOptions {
    /** 픽셀 색 차이 문턱 0~1. YIQ 지각 거리 기준, 기본 0.1 */
    threshold: number;
    /** 요소 하나에 붙은 차이 픽셀(CSS px² 기준)이 이보다 적으면 무시. 기본 4 */
    minArea: number;
    /** 집계 격자 간격 CSS px. 기본 8 */
    cellSize: number;
    /** 처리할 최대 픽셀 수. 넘으면 비교하지 않는다. 기본 40,000,000 */
    maxPixels: number;
}

export const DEFAULT_PIXEL_OPTIONS: PixelCompareOptions = {
    threshold: 0.1,
    minArea: 4,
    cellSize: 8,
    maxPixels: 40_000_000,
};

/** 차이 픽셀이 붙은 요소. side는 그 요소가 있는 화면 */
export interface PixelRegion {
    side: 'after' | 'before';
    index: number;
    label: string;
    /** 차이 면적 CSS px² (기기 픽셀을 배율²로 나눈 값) */
    area: number;
    /** 이 요소의 차이 픽셀을 감싸는 상자, 문서 좌표 CSS px */
    box: { x: number; y: number; w: number; h: number };
}

export interface PixelCompareResult {
    /** false면 비교하지 않았다(issues 참조) */
    comparable: boolean;
    issues: string[];
    width: number;
    height: number;
    /** 차이 기기 픽셀 수(크기가 달라 겹치지 않는 부분 포함) */
    diffPixels: number;
    /** diffPixels / 전체 픽셀 */
    ratio: number;
    regions: PixelRegion[];
    /** 어느 요소에도 붙지 않은 차이 면적 CSS px² */
    unownedArea: number;
}

const MAX_DELTA = 35215; // YIQ 거리의 최댓값(흰↔검)

/** 두 RGBA 픽셀의 YIQ 지각 거리 제곱. 투명은 흰 배경에 섞는다. */
function colorDelta(a: Uint8Array, i: number, b: Uint8Array, j: number): number {
    const blend = (c: number, alpha: number) => 255 + (c - 255) * alpha;
    const aa = a[i + 3]! / 255;
    const ba = b[j + 3]! / 255;
    const r1 = blend(a[i]!, aa), g1 = blend(a[i + 1]!, aa), b1 = blend(a[i + 2]!, aa);
    const r2 = blend(b[j]!, ba), g2 = blend(b[j + 1]!, ba), b2 = blend(b[j + 2]!, ba);
    const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    const y = dr * 0.29889531 + dg * 0.58662247 + db * 0.11448223;
    const iq = dr * 0.59597799 - dg * 0.2741761 - db * 0.32180189;
    const q = dr * 0.21147017 - dg * 0.52261711 + db * 0.31114694;
    return 0.5053 * y * y + 0.299 * iq * iq + 0.1957 * q * q;
}

function assertImage(image: RgbaImage, name: string): void {
    if (!Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width <= 0 || image.height <= 0 || image.data.length !== image.width * image.height * 4)
        throw new Error(name + ' 이미지 형식이 올바르지 않습니다.');
}

/** 점(문서 CSS px)을 덮는 요소: 뷰포트 안이면 소유 지도, 밖이거나 소유자가 없으면 점을 포함하는 가장 작은 상자 */
function ownerAt(record: ScreenRecord, x: number, y: number): number {
    const { ownership, document: doc } = record;
    const vx = x - doc.scrollX;
    const vy = y - doc.scrollY;
    if (vx >= 0 && vy >= 0) {
        const col = Math.floor(vx / ownership.step);
        const row = Math.floor(vy / ownership.step);
        const owner = col < ownership.cols && row < ownership.rows ? ownership.cells[row * ownership.cols + col] ?? -1 : -1;
        // -1은 기록하지 않은 레이아웃 껍데기가 맨 위라는 뜻이다. 그때는 상자로 보완한다.
        if (owner >= 0)
            return owner;
    }
    let best = -1;
    let bestArea = Infinity;
    for (const element of record.elements) {
        const { box } = element;
        const area = box.w * box.h;
        if (area > 0 && area < bestArea && x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h) {
            best = element.index;
            bestArea = area;
        }
    }
    return best;
}


/**
 * 이전·PR 스크린샷을 비교한다. 기록을 주면 차이를 요소에 붙인다(PR 화면의 소유자 우선,
 * 없으면 이전 화면의 소유자를 짝을 통해 PR 요소로 옮긴다). 크기가 다르면 겹치는 부분만 색을 비교하고
 * 나머지는 모두 차이로 센다. diff를 주면 차이 이미지를 그 버퍼에 그린다(크기는 두 이미지의 최대값).
 */
export function comparePixels(
    before: RgbaImage,
    after: RgbaImage,
    context: { before?: ScreenRecord; after?: ScreenRecord; pairs?: ElementPair[] } = {},
    options: Partial<PixelCompareOptions> = {},
    diff?: RgbaImage,
): PixelCompareResult {
    const o = { ...DEFAULT_PIXEL_OPTIONS, ...options };
    assertImage(before, '이전 화면');
    assertImage(after, 'PR 화면');
    const width = Math.max(before.width, after.width);
    const height = Math.max(before.height, after.height);
    const result: PixelCompareResult = { comparable: true, issues: [], width, height, diffPixels: 0, ratio: 0, regions: [], unownedArea: 0 };
    if (width * height > o.maxPixels) {
        result.comparable = false;
        result.issues.push('이미지가 너무 큽니다: ' + width + '×' + height + '. 픽셀 비교를 하지 않습니다.');
        return result;
    }
    if (diff && (diff.width !== width || diff.height !== height || diff.data.length !== width * height * 4))
        throw new Error('차이 이미지 크기가 올바르지 않습니다.');
    if (before.width !== after.width || before.height !== after.height)
        result.issues.push('스크린샷 크기가 다릅니다: ' + before.width + '×' + before.height + ' → ' + after.width + '×' + after.height + '. 겹치지 않는 부분은 차이로 셉니다.');

    const dpr = context.after?.environment.devicePixelRatio ?? context.before?.environment.devicePixelRatio ?? 1;
    if (context.before && context.after && context.before.environment.devicePixelRatio !== context.after.environment.devicePixelRatio)
        result.issues.push('화면 배율이 달라 PR 화면 배율로 요소에 붙입니다.');
    const cellPx = Math.max(1, Math.round(o.cellSize * dpr));
    const cols = Math.ceil(width / cellPx);
    const cells = new Map<number, { count: number; x0: number; y0: number; x1: number; y1: number }>();
    const maxDelta = MAX_DELTA * o.threshold * o.threshold;

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const inBefore = x < before.width && y < before.height;
            const inAfter = x < after.width && y < after.height;
            let different: boolean;
            const ai = (y * after.width + x) * 4;
            if (inBefore && inAfter)
                different = colorDelta(before.data, (y * before.width + x) * 4, after.data, ai) > maxDelta;
            else
                different = true;
            if (diff) {
                const di = (y * width + x) * 4;
                if (different) {
                    diff.data[di] = 255; diff.data[di + 1] = 0; diff.data[di + 2] = 0; diff.data[di + 3] = 255;
                }
                else {
                    // 같은 픽셀은 PR 화면을 흐린 회색으로
                    const source = inAfter ? after.data : before.data;
                    const si = inAfter ? ai : (y * before.width + x) * 4;
                    const gray = 255 - (255 - (source[si]! * 0.3 + source[si + 1]! * 0.59 + source[si + 2]! * 0.11)) * 0.25;
                    diff.data[di] = gray; diff.data[di + 1] = gray; diff.data[di + 2] = gray; diff.data[di + 3] = 255;
                }
            }
            if (!different)
                continue;
            result.diffPixels++;
            const key = Math.floor(y / cellPx) * cols + Math.floor(x / cellPx);
            const cell = cells.get(key);
            if (cell) {
                cell.count++;
                if (x < cell.x0) cell.x0 = x;
                if (y < cell.y0) cell.y0 = y;
                if (x > cell.x1) cell.x1 = x;
                if (y > cell.y1) cell.y1 = y;
            }
            else
                cells.set(key, { count: 1, x0: x, y0: y, x1: x, y1: y });
        }
    }
    result.ratio = Math.round((result.diffPixels / (width * height)) * 1e6) / 1e6;

    const afterOfBefore = new Map((context.pairs ?? []).map(pair => [pair.before, pair.after]));
    const regions = new Map<string, PixelRegion>();
    const scale = dpr * dpr;
    for (const cell of cells.values()) {
        const cx = (cell.x0 + cell.x1 + 1) / 2 / dpr;
        const cy = (cell.y0 + cell.y1 + 1) / 2 / dpr;
        let side: 'after' | 'before' | null = null;
        let index = -1;
        if (context.after) {
            index = ownerAt(context.after, cx, cy);
            if (index >= 0)
                side = 'after';
        }
        if (side === null && context.before) {
            const owner = ownerAt(context.before, cx, cy);
            const mapped = afterOfBefore.get(owner);
            if (mapped !== undefined) {
                side = 'after';
                index = mapped;
            }
            else if (owner >= 0) {
                side = 'before';
                index = owner;
            }
        }
        const area = cell.count / scale;
        if (side === null) {
            result.unownedArea += area;
            continue;
        }
        const record = side === 'after' ? context.after! : context.before!;
        const key = side + ':' + index;
        const box = { x: cell.x0 / dpr, y: cell.y0 / dpr, x1: (cell.x1 + 1) / dpr, y1: (cell.y1 + 1) / dpr };
        const region = regions.get(key);
        if (region) {
            region.area += area;
            const x1 = Math.max(region.box.x + region.box.w, box.x1);
            const y1 = Math.max(region.box.y + region.box.h, box.y1);
            region.box.x = Math.min(region.box.x, box.x);
            region.box.y = Math.min(region.box.y, box.y);
            region.box.w = x1 - region.box.x;
            region.box.h = y1 - region.box.y;
        }
        else
            regions.set(key, { side, index, label: describeElement(record.elements[index]!), area, box: { x: box.x, y: box.y, w: box.x1 - box.x, h: box.y1 - box.y } });
    }
    const round = (n: number) => Math.round(n * 100) / 100;
    result.unownedArea = round(result.unownedArea);
    result.regions = [...regions.values()]
        .map(region => ({ ...region, area: round(region.area), box: { x: round(region.box.x), y: round(region.box.y), w: round(region.box.w), h: round(region.box.h) } }))
        .sort((a, b) => b.area - a.area);
    return result;
}

/**
 * 픽셀 비교 결과를 구조 비교 결과에 붙인다. 구조 기록에서 이미 '변경'으로 잡힌 요소의 픽셀 차이는
 * 그 변경의 결과이므로 새 항목을 만들지 않는다. 기록에 없는 픽셀 차이만 'pixel' 변경으로 더한다.
 * 비교 제외·흔들리는 요소, minArea 미만은 약한 차이로 둔다.
 */
export function attachPixelResult(result: CompareResult, pixels: PixelCompareResult, records: { before: ScreenRecord; after: ScreenRecord }, options: Partial<PixelCompareOptions> = {}): CompareResult {
    const o = { ...DEFAULT_PIXEL_OPTIONS, ...options };
    const explained = new Set<string>();
    for (const change of result.changes) {
        if (change.severity !== 'change')
            continue;
        if (change.after !== null)
            explained.add('after:' + change.after);
        if (change.before !== null)
            explained.add('before:' + change.before);
    }
    const added: Change[] = [];
    for (const region of pixels.regions) {
        if (explained.has(region.side + ':' + region.index))
            continue;
        const element = (region.side === 'after' ? records.after : records.before).elements[region.index]!;
        const weak = element.masked || element.unstable || region.area < o.minArea;
        const note = element.masked ? '비교 제외 영역' : element.unstable ? '흔들리는 요소' : region.area < o.minArea ? '아주 작은 차이' : '구조 기록에 없는 차이';
        added.push({
            id: 'c' + (result.changes.length + added.length + 1),
            type: 'pixel',
            severity: weak ? 'minor' : 'change',
            before: region.side === 'before' ? region.index : null,
            after: region.side === 'after' ? region.index : null,
            label: region.label,
            delta: region.area,
            to: region.box.x + ',' + region.box.y + ' ' + region.box.w + '×' + region.box.h,
            note,
            region: regionOf(region.side === 'after' ? records.after : records.before, region.index),
            rule: 'YIQ 거리 > ' + (options.threshold ?? DEFAULT_PIXEL_OPTIONS.threshold) + ', 구조 변경으로 설명되지 않음' + (weak && !element.masked && !element.unstable ? ', 면적 < ' + o.minArea + 'px²' : ''),
        });
    }
    const elements = { before: { ...result.elements.before }, after: { ...result.elements.after } };
    for (const change of added) {
        if (change.before !== null)
            elements.before[change.before] = records.before.elements[change.before]!;
        if (change.after !== null)
            elements.after[change.after] = records.after.elements[change.after]!;
    }
    const changes = [...result.changes, ...added];
    return {
        ...result,
        pixels: { diffPixels: pixels.diffPixels, ratio: pixels.ratio, unownedArea: pixels.unownedArea, issues: pixels.issues, comparable: pixels.comparable },
        changes,
        elements,
        summary: { ...result.summary, changes: changes.filter(c => c.severity === 'change').length, minor: changes.filter(c => c.severity === 'minor').length },
    };
}
