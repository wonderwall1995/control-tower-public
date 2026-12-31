import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderFrameSvg } from '../core/index.ts';
import { comparePixels, createImage, cropImage, recordToDocument, type ConversionResult, type LossCode, type RgbaImage, type ScreenRecord } from '../compare/index.ts';
import { decodePng, encodePng, readPng } from '../compare/png.ts';

/**
 * 변환 충실도 자체 검사: 화면 구조 기록을 Rusty-Design 문서로 바꾸고, 그 문서를 브라우저에서 다시 그려
 * 원래 스크린샷과 픽셀 비교한다. Rusty-Design의 비교 엔진으로 Rusty-Design의 변환기를 검사하는 셈이다.
 * 일치도가 낮은데 손실 기록이 없는 요소는 변환기 버그 후보로 따로 보고한다.
 */

/** 다시 그릴 페이지. Playwright Page의 일부 */
export interface RenderPage {
    setViewportSize(size: { width: number; height: number }): Promise<void>;
    setContent(html: string): Promise<void>;
    screenshot(options: { fullPage: boolean; type: 'png' }): Promise<Uint8Array>;
}

export interface ElementFidelity {
    element: number;
    label: string;
    /** 요소 상자 면적 CSS px² */
    area: number;
    /** 다시 그린 결과와 다른 면적 CSS px² */
    diffArea: number;
    /** 1 - diffArea/area, 0~1 */
    fidelity: number;
    losses: LossCode[];
}

export interface FidelityResult {
    name: string;
    /** 다시 그린 화면이 원래 스크린샷과 같은 픽셀 비율 */
    match: number;
    conversion: ConversionResult['summary'];
    /** 차이가 있는 요소, 일치도 낮은 순 */
    elements: ElementFidelity[];
    /** 일치도 suspectBelow 미만인데 손실 기록이 없는 요소: 변환기 버그 후보 */
    suspects: ElementFidelity[];
    files: { document: string; render: string; diff: string };
}

export interface FidelityOptions {
    outDir: string;
    /** 이 일치도 미만이면 낮다고 본다. 기본 0.8 */
    suspectBelow?: number;
    /** 이보다 작은 요소는 버그 후보에서 뺀다(CSS px²). 기본 64 */
    minArea?: number;
}

export async function checkFidelity(render: RenderPage, record: ScreenRecord, screenshotPath: string, options: FidelityOptions): Promise<FidelityResult> {
    const suspectBelow = options.suspectBelow ?? 0.8;
    const minArea = options.minArea ?? 64;
    const conversion = recordToDocument(record);
    const frame = conversion.document.pages[0]!.frames[0]!;
    const svg = renderFrameSvg(conversion.document, conversion.pageId, conversion.frameId);
    await render.setViewportSize({ width: frame.width, height: Math.min(frame.height, record.environment.viewport.height) });
    await render.setContent('<!doctype html><html><head><style>html,body{margin:0;padding:0;background:#fff}svg{display:block}</style></head><body>' + svg + '</body></html>');
    const rendered = decodePng(await render.screenshot({ fullPage: true, type: 'png' }));
    const dpr = record.environment.devicePixelRatio;
    const original = cropImage(await readPng(screenshotPath), { x: 0, y: 0, w: frame.width, h: frame.height }, dpr, 0, Number.MAX_SAFE_INTEGER)!;
    const target: RgbaImage = cropImage(rendered, { x: 0, y: 0, w: frame.width, h: frame.height }, dpr, 0, Number.MAX_SAFE_INTEGER)!;
    const diff = createImage(Math.max(original.width, target.width), Math.max(original.height, target.height));
    const pixels = comparePixels(original, target, { after: record }, {}, diff);

    const lossesOf = new Map<number, LossCode[]>();
    for (const loss of conversion.losses)
        lossesOf.set(loss.element, [...new Set([...(lossesOf.get(loss.element) ?? []), loss.code])]);
    const converted = new Set(conversion.trace.map(item => item.element));
    const elements: ElementFidelity[] = pixels.regions.filter(region => region.side === 'after').map(region => {
        const element = record.elements[region.index]!;
        const area = Math.max(1, element.box.w * element.box.h);
        const fidelity = Math.max(0, Math.round((1 - region.area / area) * 1000) / 1000);
        return { element: region.index, label: region.label, area: Math.round(area * 100) / 100, diffArea: region.area, fidelity, losses: lossesOf.get(region.index) ?? (converted.has(region.index) ? [] : ['node-limit']) };
    }).sort((a, b) => a.fidelity - b.fidelity || b.diffArea - a.diffArea);
    const suspects = elements.filter(item => item.fidelity < suspectBelow && item.area >= minArea && item.losses.length === 0);

    await mkdir(options.outDir, { recursive: true });
    const files = {
        document: join(options.outDir, record.name + '.rusty.json'),
        render: join(options.outDir, record.name + '.render.png'),
        diff: join(options.outDir, record.name + '.fidelity-diff.png'),
    };
    await writeFile(files.document, JSON.stringify(conversion.document, null, 2) + '\n', 'utf8');
    await writeFile(files.render, encodePng(target));
    await writeFile(files.diff, encodePng(diff));
    const result: FidelityResult = { name: record.name, match: Math.round((1 - pixels.ratio) * 10000) / 10000, conversion: conversion.summary, elements, suspects, files };
    await writeFile(join(options.outDir, record.name + '.fidelity.json'), JSON.stringify({ ...result, losses: conversion.losses, trace: conversion.trace }, null, 1) + '\n', 'utf8');
    return result;
}
