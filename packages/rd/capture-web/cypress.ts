// Cypress 보류(REQ-0021, 사용자 지시: Playwright만 사용). 배포 exports·빌드에서 빠져 있다. 되살리는 방법은 cli/setup.ts의 CYPRESS_ENABLED 주석.
import type { ScreenRecord } from '../compare/index.ts';
import { collectScreenRecord, restorePage, stabilizePage, type CollectOptions } from './collect.ts';
import { assertCaptureName, markUnstable } from './index.ts';

/**
 * Cypress 테스트 러너용 캡처(브라우저 쪽). 테스트 대상 웹앱과 무관하게, Cypress로 테스트를 짜는 프로젝트라면 같은 기록 형식으로 찍는다.
 * 기록 저장·스크린샷 이동은 Node 쪽 플러그인(`@wonderwall1995/control-tower-rd/cypress-plugin`의 registerRustyCapture)이 맡는다.
 * Cypress에 의존하지 않도록 필요한 명령만 최소 인터페이스로 받는다.
 */

/** Cypress 체인의 필요한 부분 */
export interface CypressChain<T> {
    then<U>(callback: (value: T) => U | PromiseLike<U> | CypressChain<U>): CypressChain<U>;
}

/** cy 객체의 필요한 부분 */
export interface CypressLike {
    window(options?: { log?: boolean }): CypressChain<Window>;
    wait(ms: number, options?: { log?: boolean }): CypressChain<unknown>;
    task(name: string, arg: unknown, options?: { log?: boolean }): CypressChain<unknown>;
    screenshot(name: string, options: { capture: 'fullPage'; blackout: string[]; log?: boolean }): CypressChain<unknown>;
}

export interface RustyCypressOptions {
    /** 캡처 이름. 화면 크기를 넣기를 권장한다(예: checkout@1440x900). */
    name: string;
    mask?: string[];
    step?: number;
    /** 흔들리는 요소 판정을 위한 두 번째 기록까지의 간격 ms. 0이면 한 번만 찍는다. 기본 150 */
    stabilityDelay?: number;
    idAttributes?: string[];
    /** PNG 스크린샷도 저장할지. 기본 true */
    screenshot?: boolean;
}

/** 플러그인과 약속한 이름: 기록 저장 task, 스크린샷 이름 접두사 */
export const RUSTY_SAVE_TASK = 'rusty:save-record';
export const RUSTY_SCREENSHOT_PREFIX = 'rusty--';

/** 테스트에서 직접 쓰기 위한 내부 의존(단위 테스트에서 바꿔 끼운다) */
export interface CaptureFunctions {
    collect: (win: Window, options: CollectOptions) => ScreenRecord;
    stabilize: (win: Window) => void;
    restore: (win: Window) => void;
}

const DEFAULT_FUNCTIONS: CaptureFunctions = { collect: collectScreenRecord, stabilize: stabilizePage, restore: restorePage };

/** 테스트 중 페이지 진입 직후 화면 구조 기록과 스크린샷을 Cypress 명령 큐에 넣는다. */
export function rustyCaptureCypress(cy: CypressLike, options: RustyCypressOptions, functions: CaptureFunctions = DEFAULT_FUNCTIONS): CypressChain<unknown> {
    assertCaptureName(options.name);
    const collect: CollectOptions = { name: options.name, step: options.step ?? 8, mask: options.mask ?? [], capturedAt: new Date().toISOString(), ...(options.idAttributes ? { idAttributes: options.idAttributes } : {}) };
    const delay = options.stabilityDelay ?? 150;
    cy.window({ log: false }).then(win => win.document.fonts.ready.then(() => new Promise(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)))));
    cy.window({ log: false }).then(win => functions.stabilize(win));
    let first: ScreenRecord;
    cy.window({ log: false }).then(win => { first = functions.collect(win, collect); });
    if (delay > 0)
        cy.wait(delay, { log: false });
    cy.window({ log: false }).then(win => cy.task(RUSTY_SAVE_TASK, { record: delay > 0 ? markUnstable(first, functions.collect(win, collect)) : first }, { log: false }));
    if (options.screenshot !== false)
        cy.screenshot(RUSTY_SCREENSHOT_PREFIX + options.name, { capture: 'fullPage', blackout: options.mask ?? [], log: false });
    return cy.window({ log: false }).then(win => functions.restore(win));
}

/** Cypress.Commands.add로 `cy.rustyCapture(name, options)` 명령을 등록한다(support 파일에서 한 번). */
export function addRustyCaptureCommand(commands: { add(name: string, fn: (...args: never[]) => unknown): void }, cy: CypressLike): void {
    commands.add('rustyCapture', (name: string, options: Omit<RustyCypressOptions, 'name'> = {}) => rustyCaptureCypress(cy, { ...options, name }));
}
