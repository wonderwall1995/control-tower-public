import type { RecordedElement, ScreenRecord } from '../compare/index.ts';
export { collectScreenRecord, stabilizePage, restorePage, type CollectOptions } from './collect.ts';

const CAPTURE_NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,99}$/;

/** 캡처 이름은 파일 이름으로 쓰므로 경로 문자를 허용하지 않는다. */
export function assertCaptureName(name: string): void {
    if (!CAPTURE_NAME.test(name) || name.includes('..'))
        throw new Error('캡처 이름은 영문·숫자·._@-만 쓸 수 있습니다(최대 100자): ' + name);
}

function sameElement(a: RecordedElement, b: RecordedElement): boolean {
    return a.text === b.text
        && a.box.x === b.box.x && a.box.y === b.box.y && a.box.w === b.box.w && a.box.h === b.box.h
        && JSON.stringify(a.style) === JSON.stringify(b.style);
}

/** 같은 페이지를 두 번 찍은 기록을 비교해 달라진 요소를 흔들리는 요소로 표시한다. 두 번째 기록을 돌려준다. */
export function markUnstable(first: ScreenRecord, second: ScreenRecord): ScreenRecord {
    const earlier = new Map<string, RecordedElement[]>();
    for (const element of first.elements) {
        const list = earlier.get(element.path) ?? [];
        list.push(element);
        earlier.set(element.path, list);
    }
    for (const element of second.elements) {
        const candidates = earlier.get(element.path);
        const previous = candidates?.shift();
        if (!previous || !sameElement(previous, element))
            element.unstable = true;
    }
    return second;
}
