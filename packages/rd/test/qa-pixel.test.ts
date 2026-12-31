import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachPixelResult, compareRecords, comparePixels, createImage, renderMarkdownReport, type RgbaImage } from '../compare/index.ts';
import { decodePng, encodePng } from '../compare/png.ts';
import { element, record } from './qa-helpers.ts';

/** 흰 바탕에 사각형들을 칠한 이미지 */
function paint(width: number, height: number, rects: { x: number; y: number; w: number; h: number; rgb: [number, number, number] }[] = []): RgbaImage {
    const image = createImage(width, height);
    image.data.fill(255);
    for (const rect of rects) {
        for (let y = rect.y; y < rect.y + rect.h; y++) {
            for (let x = rect.x; x < rect.x + rect.w; x++) {
                const i = (y * width + x) * 4;
                image.data[i] = rect.rgb[0]; image.data[i + 1] = rect.rgb[1]; image.data[i + 2] = rect.rgb[2];
            }
        }
    }
    return image;
}

/** 소유 지도를 요소 상자로 채운 기록(뷰포트 100×100, 간격 10) */
function owned(elements: ReturnType<typeof element>[]) {
    const r = record('p', elements, { width: 100, height: 100 });
    const cells: number[] = [];
    for (let row = 0; row < 10; row++) {
        for (let col = 0; col < 10; col++) {
            const x = col * 10 + 5, y = row * 10 + 5;
            const hit = [...elements].reverse().find(e => x >= e.box.x && x < e.box.x + e.box.w && y >= e.box.y && y < e.box.y + e.box.h);
            cells.push(hit ? hit.index : -1);
        }
    }
    r.ownership = { step: 10, cols: 10, rows: 10, cells };
    return r;
}

void test('Identical screenshots have no pixel difference', () => {
    const image = paint(100, 100, [{ x: 10, y: 10, w: 20, h: 20, rgb: [37, 99, 235] }]);
    const result = comparePixels(image, structuredClone(image));
    assert.equal(result.comparable, true);
    assert.equal(result.diffPixels, 0);
    assert.deepEqual(result.regions, []);
});

void test('Pixel differences below the perceptual threshold are ignored', () => {
    const before = paint(50, 50, [{ x: 0, y: 0, w: 50, h: 50, rgb: [100, 100, 100] }]);
    const after = paint(50, 50, [{ x: 0, y: 0, w: 50, h: 50, rgb: [102, 101, 100] }]);
    assert.equal(comparePixels(before, after).diffPixels, 0);
    const strong = paint(50, 50, [{ x: 0, y: 0, w: 50, h: 50, rgb: [160, 100, 100] }]);
    assert.equal(comparePixels(before, strong).diffPixels, 2500);
});

void test('Pixel differences are attributed to the owning element and drawn in the diff image', () => {
    const elements = [element(0, { tag: 'canvas', kind: 'image', testId: 'chart', box: { x: 0, y: 0, w: 50, h: 50 } }), element(1, { testId: 'side', box: { x: 50, y: 0, w: 50, h: 100 } })];
    const before = paint(100, 100);
    const after = paint(100, 100, [{ x: 10, y: 10, w: 10, h: 10, rgb: [220, 38, 38] }]);
    const diff = createImage(100, 100);
    const records = { before: owned(elements), after: owned(structuredClone(elements)) };
    const structural = compareRecords(records.before, records.after);
    assert.deepEqual(structural.changes, []); // canvas 내부 변화는 구조 기록에 없다
    const pixels = comparePixels(before, after, { ...records, pairs: structural.pairs }, {}, diff);
    assert.equal(pixels.diffPixels, 100);
    assert.deepEqual(pixels.regions.map(r => [r.label, r.area, r.box]), [['[data-testid=chart]', 100, { x: 10, y: 10, w: 10, h: 10 }]]);
    assert.deepEqual([...diff.data.subarray((15 * 100 + 15) * 4, (15 * 100 + 15) * 4 + 4)], [255, 0, 0, 255]);
    assert.notEqual(diff.data[(50 * 100 + 50) * 4 + 1], 0);

    const merged = attachPixelResult(structural, pixels, records);
    assert.deepEqual(merged.changes.map(c => [c.label, c.type, c.severity, c.note]), [['[data-testid=chart]', 'pixel', 'change', '구조 기록에 없는 차이']]);
    assert.equal(merged.summary.changes, 1);
    const markdown = renderMarkdownReport(merged);
    assert.match(markdown, /픽셀: 차이 100px \(1%\)/);
    assert.match(markdown, /\| \[data-testid=chart\] \| 픽셀 · 100px² · 구조 기록에 없는 차이 \|/);
});

void test('Pixel differences already explained by a structural change are not reported twice', () => {
    const before = [element(0, { testId: 'cta', box: { x: 0, y: 0, w: 50, h: 50 } })];
    const after = [element(0, { testId: 'cta', box: { x: 0, y: 0, w: 50, h: 50 }, style: { ...before[0]!.style, backgroundColor: 'rgb(22, 163, 74)' } })];
    const records = { before: owned(before), after: owned(after) };
    const structural = compareRecords(records.before, records.after);
    const pixels = comparePixels(paint(100, 100, [{ x: 0, y: 0, w: 50, h: 50, rgb: [37, 99, 235] }]), paint(100, 100, [{ x: 0, y: 0, w: 50, h: 50, rgb: [22, 163, 74] }]), { ...records, pairs: structural.pairs });
    const merged = attachPixelResult(structural, pixels, records);
    assert.deepEqual(merged.changes.map(c => c.type), ['style']);
});

void test('Masked, unstable and tiny pixel differences are minor; removed elements and unowned areas are kept', () => {
    const elements = [
        element(0, { masked: true, text: null, box: { x: 0, y: 0, w: 30, h: 30 } }),
        element(1, { unstable: true, box: { x: 40, y: 0, w: 30, h: 30 } }),
        element(2, { testId: 'tiny', box: { x: 0, y: 40, w: 30, h: 30 } }),
    ];
    const records = { before: owned(elements), after: owned(structuredClone(elements)) };
    const structural = compareRecords(records.before, records.after);
    const after = paint(100, 100, [
        { x: 0, y: 0, w: 10, h: 10, rgb: [0, 0, 0] },
        { x: 40, y: 0, w: 10, h: 10, rgb: [0, 0, 0] },
        { x: 0, y: 40, w: 1, h: 2, rgb: [0, 0, 0] },
        { x: 90, y: 90, w: 5, h: 5, rgb: [0, 0, 0] },
    ]);
    const pixels = comparePixels(paint(100, 100), after, { ...records, pairs: structural.pairs });
    assert.equal(pixels.unownedArea, 25);
    const merged = attachPixelResult(structural, pixels, records);
    assert.deepEqual(merged.changes.map(c => [c.after, c.severity, c.note]).sort(), [[0, 'minor', '비교 제외 영역'], [1, 'minor', '흔들리는 요소'], [2, 'minor', '아주 작은 차이']]);

    // PR 화면에 소유자가 없으면 이전 화면의 (삭제된) 요소에 붙인다.
    const gone = owned([element(0, { testId: 'banner', box: { x: 0, y: 0, w: 100, h: 20 } })]);
    const empty = owned([]);
    const removed = compareRecords(gone, empty);
    const removedPixels = comparePixels(paint(100, 100, [{ x: 0, y: 0, w: 100, h: 20, rgb: [0, 0, 0] }]), paint(100, 100), { before: gone, after: empty, pairs: removed.pairs });
    assert.deepEqual(removedPixels.regions.map(r => [r.side, r.label, r.area]), [['before', '[data-testid=banner]', 2000]]);
    assert.deepEqual(attachPixelResult(removed, removedPixels, { before: gone, after: empty }).changes.map(c => c.type), ['removed']);
});

void test('Different screenshot sizes count the non-overlapping area; device pixel ratio converts to CSS px', () => {
    const result = comparePixels(paint(10, 10), paint(10, 12));
    assert.equal(result.diffPixels, 20);
    assert.match(result.issues[0]!, /스크린샷 크기가 다릅니다/);

    const elements = [element(0, { testId: 'hero', box: { x: 0, y: 0, w: 100, h: 100 } })];
    const hi = owned(elements);
    hi.environment.devicePixelRatio = 2;
    const pixels = comparePixels(paint(200, 200), paint(200, 200, [{ x: 20, y: 20, w: 20, h: 20, rgb: [0, 0, 0] }]), { before: hi, after: structuredClone(hi), pairs: [{ before: 0, after: 0, confidence: 1, via: 'testId', reason: { key: 'hero' } }] });
    assert.deepEqual(pixels.regions.map(r => [r.area, r.box]), [[100, { x: 10, y: 10, w: 10, h: 10 }]]);

    assert.equal(comparePixels(paint(10, 10), paint(10, 10), {}, { maxPixels: 50 }).comparable, false);
    assert.throws(() => comparePixels({ width: 2, height: 2, data: new Uint8Array(3) }, paint(2, 2)), /형식/);
});

void test('PNG round trip keeps RGBA pixels', () => {
    const image = paint(7, 5, [{ x: 1, y: 1, w: 3, h: 2, rgb: [12, 34, 56] }]);
    image.data[3] = 128;
    const decoded = decodePng(encodePng(image));
    assert.equal(decoded.width, 7);
    assert.equal(decoded.height, 5);
    assert.deepEqual([...decoded.data], [...image.data]);
});
