import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ScreenRecord } from '../compare/index.ts';
import { collectScreenRecord, restorePage, stabilizePage, type CollectOptions } from './collect.ts';
import { assertCaptureName, markUnstable } from './index.ts';

/** Playwright Page에서 캡처에 필요한 부분만. @playwright/test에 의존하지 않는다. */
export interface CapturePage<Locator> {
    evaluate(expression: string): Promise<unknown>;
    screenshot(options: { path: string; fullPage: boolean; animations: 'disabled'; caret: 'hide'; mask: Locator[] }): Promise<unknown>;
    locator(selector: string): Locator;
    waitForTimeout(ms: number): Promise<void>;
}

export interface RustyCaptureOptions {
    /** 캡처 이름. 파일 이름과 비교 단위가 된다. 화면 크기를 넣기를 권장한다(예: checkout@1440x900). */
    name: string;
    /** 저장 폴더. 기본 qa-captures */
    outDir?: string;
    /** 비교 제외 선택자(날짜·사용자명 등) */
    mask?: string[];
    /** 소유 지도 격자 간격 px. 기본 8 */
    step?: number;
    /** 흔들리는 요소 판정을 위한 두 번째 기록까지의 간격 ms. 0이면 한 번만 찍는다. 기본 150 */
    stabilityDelay?: number;
    /** 기본 테스트 속성(data-testid 등)보다 먼저 볼 식별자 속성. 예: ['data-ui-id'] */
    idAttributes?: string[];
    /** PNG 스크린샷도 저장할지. 기본 true */
    screenshot?: boolean;
}

export interface RustyCaptureResult {
    record: ScreenRecord;
    recordPath: string;
    screenshotPath: string | null;
}

/** 함수 원문을 페이지에서 실행할 식으로 만든다. 함수는 바깥을 참조하지 않아야 한다. */
function call(fn: { toString(): string }, arg?: unknown): string {
    return '(' + fn.toString() + ')(window' + (arg === undefined ? '' : ', ' + JSON.stringify(arg)) + ')';
}

/** 테스트 중 페이지 진입 직후 화면 구조 기록과 스크린샷을 저장한다. 제품 코드에는 아무것도 넣지 않는다. */
export async function rustyCapture<Locator>(page: CapturePage<Locator>, options: RustyCaptureOptions): Promise<RustyCaptureResult> {
    assertCaptureName(options.name);
    const outDir = options.outDir ?? 'qa-captures';
    const collect: CollectOptions = { name: options.name, step: options.step ?? 8, mask: options.mask ?? [], capturedAt: new Date().toISOString(), ...(options.idAttributes ? { idAttributes: options.idAttributes } : {}) };
    const delay = options.stabilityDelay ?? 150;
    await mkdir(outDir, { recursive: true });
    await page.evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
    await page.evaluate(call(stabilizePage));
    try {
        let record = await page.evaluate(call(collectScreenRecord, collect)) as ScreenRecord;
        if (delay > 0) {
            await page.waitForTimeout(delay);
            const second = await page.evaluate(call(collectScreenRecord, collect)) as ScreenRecord;
            record = markUnstable(record, second);
        }
        const recordPath = join(outDir, options.name + '.json');
        await writeFile(recordPath, JSON.stringify(record, null, 1) + '\n', 'utf8');
        let screenshotPath: string | null = null;
        if (options.screenshot !== false) {
            screenshotPath = join(outDir, options.name + '.png');
            await page.screenshot({ path: screenshotPath, fullPage: true, animations: 'disabled', caret: 'hide', mask: (options.mask ?? []).map(selector => page.locator(selector)) });
        }
        return { record, recordPath, screenshotPath };
    }
    finally {
        await page.evaluate(call(restorePage));
    }
}
