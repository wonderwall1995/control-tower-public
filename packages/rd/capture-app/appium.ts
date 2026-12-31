import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertCaptureName } from '../capture-web/index.ts';
import { SCREEN_RECORD_SCHEMA, SCREEN_RECORD_VERSION, type Box, type ElementKind, type ElementStyle, type RecordedElement, type ScreenRecord } from '../compare/record.ts';
import { decodePng, encodePng } from '../compare/png.ts';

/**
 * 네이티브 앱 화면 기록(REQ-0085): Appium의 page source(XML)와 스크린샷을 웹 캡처와 같은 ScreenRecord로 바꾼다.
 * XML에는 색·글꼴이 없으므로 스타일은 비워 둔다(비교 엔진은 빈 값을 건너뛴다). 색 차이는 픽셀 비교가 잡는다.
 */

/** WebdriverIO의 browser(driver)에서 필요한 부분만. webdriverio에 의존하지 않는다. */
export interface AppiumDriver {
    getPageSource(): Promise<string>;
    takeScreenshot(): Promise<string>;
}

export interface AppiumCaptureOptions {
    /** 캡처 이름. 파일 이름과 비교 단위. 기기 구분을 넣기를 권장한다(예: signin@pixel7). */
    name: string;
    /** 저장 폴더. 기본 RUSTY_QA_CAPTURES 또는 qa-captures */
    outDir?: string;
    /** 비교 제외: 식별자(resource-id 끝 이름·content-desc·iOS name) 또는 화면 좌표 상자(시계·배터리 등) */
    mask?: (string | Box)[];
}

export interface AppiumRecordOptions {
    name: string;
    mask?: (string | Box)[];
    /** 스크린샷 크기(px). Android는 좌표 단위가 같고, iOS는 pt와의 비율이 배율이 된다. */
    screenshot: { width: number; height: number };
    capturedAt?: string;
}

const EMPTY_STYLE: ElementStyle = {
    color: '', backgroundColor: '', backgroundImage: '', fontFamily: '', fontSize: '', fontWeight: '', fontStyle: '', lineHeight: '', letterSpacing: '',
    textAlign: '', textDecoration: '', borderWidth: '', borderStyle: '', borderColor: '', borderRadius: '', boxShadow: '', opacity: 1, zIndex: '',
};
const STEP = 8;
const MAX_SOURCE = 20_000_000;

interface Node {
    tag: string;
    attributes: Record<string, string>;
    children: Node[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (value: string) => value.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => name[0] === '#'
    ? String.fromCodePoint(Number(name[1] === 'x' || name[1] === 'X' ? '0' + name.slice(1) : name.slice(1)))
    : ENTITIES[name] ?? whole);

/** page source는 태그와 속성만 있는 XML이라 태그 단위로 읽는다. */
function parseXml(source: string): Node {
    if (source.length > MAX_SOURCE)
        throw new Error('page source가 너무 큽니다.');
    const root: Node = { tag: '', attributes: {}, children: [] };
    const stack = [root];
    // 태그 이름을 찾은 뒤 속성을 하나씩 이어 읽는다(한 식으로 묶으면 반복이 겹친다). 속성값 안의 '>'도 값이다.
    const open = /<(\/?)([A-Za-z_][\w.$:-]*)/g;
    const attribute = /\s+([\w.:-]+)="([^"]*)"/y;
    const end = /\s*(\/?)>/y;
    for (let match = open.exec(source); match; match = open.exec(source)) {
        const [, closing, tag] = match;
        const node: Node = { tag: tag!, attributes: {}, children: [] };
        let at = attribute.lastIndex = open.lastIndex;
        for (let pair = attribute.exec(source); pair; pair = attribute.exec(source)) {
            node.attributes[pair[1]!] = decode(pair[2]!);
            at = attribute.lastIndex;
        }
        end.lastIndex = at;
        const tail = end.exec(source);
        if (!tail)
            continue;
        open.lastIndex = end.lastIndex;
        if (closing) {
            if (stack.length > 1)
                stack.pop();
            continue;
        }
        stack.at(-1)!.children.push(node);
        if (!tail[1])
            stack.push(node);
    }
    return root;
}

/** Android는 bounds="[x1,y1][x2,y2]", iOS는 x·y·width·height 속성 */
function boxOf(attributes: Record<string, string>): Box | null {
    const bounds = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attributes.bounds ?? '');
    const box = bounds
        ? { x: Number(bounds[1]), y: Number(bounds[2]), w: Number(bounds[3]) - Number(bounds[1]), h: Number(bounds[4]) - Number(bounds[2]) }
        : { x: Number(attributes.x), y: Number(attributes.y), w: Number(attributes.width), h: Number(attributes.height) };
    return Object.values(box).every(Number.isFinite) && box.w > 0 && box.h > 0 ? box : null;
}

/** 클래스·타입 이름의 끝 낱말로 종류와 역할을 정한다. */
function classify(tag: string, text: string): { kind: ElementKind; role: string } {
    const name = tag.replace(/^XCUIElementType/, '').split('.').pop()!;
    const roles: [RegExp, string][] = [[/EditText|TextField|TextView$|SearchField/, 'textbox'], [/CheckBox/, 'checkbox'], [/RadioButton/, 'radio'], [/Switch|Toggle/, 'switch'], [/Button/, 'button'], [/SeekBar|Slider/, 'slider']];
    // Android TextView는 글자이고, iOS TextView(여러 줄 입력)만 입력 요소다.
    const role = roles.find(([pattern]) => pattern.test(name) && !(name === 'TextView' && !tag.startsWith('XCUI')))?.[1] ?? '';
    if (role)
        return { kind: 'control', role };
    if (/Image|Icon$/.test(name))
        return { kind: 'image', role: 'img' };
    return { kind: text ? 'text' : 'box', role: '' };
}

const contains = (box: Box, x: number, y: number) => x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;

export function appiumRecord(source: string, options: AppiumRecordOptions): ScreenRecord {
    assertCaptureName(options.name);
    const tree = parseXml(source);
    const top = tree.children[0];
    if (!top || (top.tag !== 'hierarchy' && !top.tag.startsWith('AppiumAUT') && !top.tag.startsWith('XCUIElementType')))
        throw new Error('네이티브 앱 page source가 아닙니다. NATIVE_APP 컨텍스트에서 캡처하세요.');
    const ios = top.tag !== 'hierarchy';
    const elements: RecordedElement[] = [];
    const maskedIds = new Set((options.mask ?? []).filter(item => typeof item === 'string'));
    const maskedBoxes = (options.mask ?? []).filter(item => typeof item !== 'string');
    let appWidth = 0;

    const walk = (node: Node, parent: number, path: string, hidden: boolean) => {
        const a = node.attributes;
        const box = boxOf(a);
        if (node.tag === 'XCUIElementTypeApplication' && box)
            appWidth ||= box.w;
        // 비밀번호 입력은 값을 남기지 않는다.
        const secret = a.password === 'true' || node.tag === 'XCUIElementTypeSecureTextField';
        // iOS name은 식별자가 없으면 label과 같다. 그때는 식별자로 쓰지 않는다(글자가 바뀌면 다른 요소가 된다).
        const resource = a['resource-id']?.split(':id/').pop();
        // Android content-desc는 text가 따로 있을 때만 식별자다. text가 비면 화면 글자다(Flutter는 글자를 여기에 넣는다).
        const testId = ios ? (a.name && a.name !== a.label ? a.name : null) : resource || (a.text ? a['content-desc'] : '') || null;
        const attribute = ios ? 'name' : resource ? 'resource-id' : 'content-desc';
        const label = ios ? a.label ?? '' : a['content-desc'] ?? '';
        const masked = hidden || [resource, a['content-desc'], a.name].some(value => value !== undefined && value !== '' && maskedIds.has(value));
        const text = (secret ? '' : ios ? a.value ?? (node.children.length === 0 ? label : '') : a.text || label).replace(/\s+/g, ' ').trim().slice(0, 200);
        let own = parent;
        if (box && a.displayed !== 'false' && a.visible !== 'false' && node !== top) {
            own = elements.length;
            const { kind, role } = classify(node.tag, text || label);
            elements.push({
                index: own, parent, tag: node.tag.replace(/^XCUIElementType/, '').split('.').pop()!.toLowerCase(), role, kind,
                testId, ...(testId ? { testIdAttribute: attribute } : {}), id: null, path,
                text: masked ? null : text, ...(label && !masked && !secret ? { name: label.slice(0, 200) } : {}),
                box, style: { ...EMPTY_STYLE }, visibleRatio: null,
                masked: masked || maskedBoxes.some(area => contains(area, box.x + box.w / 2, box.y + box.h / 2)), unstable: false,
            });
        }
        const seen = new Map<string, number>();
        for (const child of node.children) {
            const count = (seen.get(child.tag) ?? 0) + 1;
            seen.set(child.tag, count);
            walk(child, own, path + '>' + child.tag + ':' + count, masked);
        }
    };
    walk(top, -1, top.tag, false);
    if (!elements.length)
        throw new Error('page source에 보이는 요소가 없습니다.');

    // iOS 좌표는 pt, 스크린샷은 px. Android는 둘 다 px이다.
    const ratio = ios && appWidth ? Math.round((options.screenshot.width / appWidth) * 100) / 100 : 1;
    const viewport = { width: Math.round(options.screenshot.width / ratio), height: Math.round(options.screenshot.height / ratio) };
    // 소유 지도: 문서 순서로 덮어 그려 뒤에 오는 요소가 위에 남는다.
    const cols = Math.ceil(viewport.width / STEP);
    const rows = Math.ceil(viewport.height / STEP);
    const cells = new Array<number>(cols * rows).fill(-1);
    for (const { index, box } of elements)
        for (let row = Math.max(0, Math.round(box.y / STEP)); row < Math.min(rows, Math.round((box.y + box.h) / STEP)); row++)
            for (let col = Math.max(0, Math.round(box.x / STEP)); col < Math.min(cols, Math.round((box.x + box.w) / STEP)); col++)
                cells[row * cols + col] = index;
    return {
        schema: SCREEN_RECORD_SCHEMA, version: SCREEN_RECORD_VERSION, name: options.name, capturedAt: options.capturedAt ?? new Date().toISOString(),
        environment: { userAgent: 'appium ' + (ios ? 'ios' : 'android'), viewport, devicePixelRatio: ratio, url: 'app:' + (top.children[0]?.attributes.package ?? top.tag) },
        document: { ...viewport, scrollX: 0, scrollY: 0 },
        elements, ownership: { step: STEP, cols, rows, cells },
    };
}

/** 비교 제외 영역을 스크린샷에서도 검게 칠한다(픽셀 비교와 증거 조각에 남지 않게). */
function paint(png: Buffer, record: ScreenRecord, boxes: Box[]): Buffer {
    const image = decodePng(png);
    const areas = [...boxes, ...record.elements.filter(element => element.masked).map(element => element.box)];
    const ratio = record.environment.devicePixelRatio;
    for (const box of areas) {
        for (let y = Math.max(0, Math.floor(box.y * ratio)); y < Math.min(image.height, Math.ceil((box.y + box.h) * ratio)); y++) {
            for (let x = Math.max(0, Math.floor(box.x * ratio)); x < Math.min(image.width, Math.ceil((box.x + box.w) * ratio)); x++)
                image.data.set([0, 0, 0, 255], (y * image.width + x) * 4);
        }
    }
    return encodePng(image);
}

/** 테스트 중 화면이 자리 잡은 뒤 호출한다. <이름>.json과 <이름>.png를 쓴다. */
export async function rustyCapture(driver: AppiumDriver, options: AppiumCaptureOptions): Promise<{ record: ScreenRecord; recordPath: string; screenshotPath: string }> {
    assertCaptureName(options.name);
    const outDir = options.outDir ?? process.env.RUSTY_QA_CAPTURES ?? 'qa-captures';
    const source = await driver.getPageSource();
    let png: Buffer = Buffer.from(await driver.takeScreenshot(), 'base64');
    // PNG IHDR: 폭·높이는 16·20번째 바이트
    const record = appiumRecord(source, { name: options.name, ...(options.mask ? { mask: options.mask } : {}), screenshot: { width: png.readUInt32BE(16), height: png.readUInt32BE(20) } });
    if (record.elements.some(element => element.masked) || options.mask?.some(item => typeof item !== 'string'))
        png = paint(png, record, (options.mask ?? []).filter(item => typeof item !== 'string'));
    await mkdir(outDir, { recursive: true });
    const recordPath = join(outDir, options.name + '.json');
    const screenshotPath = join(outDir, options.name + '.png');
    await writeFile(recordPath, JSON.stringify(record, null, 1) + '\n', 'utf8');
    await writeFile(screenshotPath, png);
    return { record, recordPath, screenshotPath };
}
