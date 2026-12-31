import type { Change, CompareResult, IntentCategory, IntentItem, ReportEntry } from '@wonderwall1995/control-tower-rd';

/**
 * QA 모드가 여는 리포트 묶음. `rusty-design qa compare`가 쓴 폴더(report.json, screens/<화면>.before|after.png,
 * <화면>.diff.png)를 파일 목록으로 받아 화면별로 정리한다. 화면 그리기와 무관한 순수 함수라 단위 테스트한다.
 */

export interface QaFile<T> {
    /** 폴더 선택이면 webkitRelativePath, 아니면 파일 이름 */
    path: string;
    file: T;
}

export interface QaScreen<T> {
    name: string;
    entry: ReportEntry;
    images: { before?: T; after?: T; diff?: T };
}

export interface QaBundle<T> {
    baseCommit: string | null;
    headCommit: string | null;
    screens: QaScreen<T>[];
}

const base = (path: string) => path.replace(/\\/g, '/').split('/').pop() ?? '';

/** report.json을 찾아 읽고 같은 폴더 아래의 화면 이미지를 짝지운다. */
export async function readQaBundle<T>(files: QaFile<T>[], readText: (file: T) => Promise<string>): Promise<QaBundle<T>> {
    const reports = files.filter(item => base(item.path) === 'report.json').sort((a, b) => a.path.length - b.path.length);
    const report = reports[0];
    if (!report)
        throw new Error('report.json이 없습니다. rusty-design qa compare가 쓴 리포트 폴더를 선택하세요.');
    const root = report.path.replace(/\\/g, '/').slice(0, -'report.json'.length);
    const parsed = JSON.parse(await readText(report.file)) as { baseCommit?: unknown; headCommit?: unknown; entries?: unknown };
    if (!parsed || !Array.isArray(parsed.entries))
        throw new Error('report.json 형식이 아닙니다.');
    const byPath = new Map(files.map(item => [item.path.replace(/\\/g, '/'), item.file]));
    const screens = (parsed.entries as ReportEntry[]).filter(entry => entry && typeof entry.name === 'string').map(entry => ({
        name: entry.name,
        entry,
        images: {
            ...(byPath.has(root + 'screens/' + entry.name + '.before.png') ? { before: byPath.get(root + 'screens/' + entry.name + '.before.png')! } : {}),
            ...(byPath.has(root + 'screens/' + entry.name + '.after.png') ? { after: byPath.get(root + 'screens/' + entry.name + '.after.png')! } : {}),
            ...(byPath.has(root + entry.name + '.diff.png') ? { diff: byPath.get(root + entry.name + '.diff.png')! } : {}),
        },
    }));
    return { baseCommit: typeof parsed.baseCommit === 'string' ? parsed.baseCommit : null, headCommit: typeof parsed.headCommit === 'string' ? parsed.headCommit : null, screens };
}

export type QaView = 'after' | 'before' | 'overlay' | 'diff';

export interface QaBox {
    change: Change;
    /** 상자가 그려지는 화면: PR 화면 요소면 after, 삭제처럼 이전 화면에만 있으면 before */
    side: 'after' | 'before';
    x: number;
    y: number;
    w: number;
    h: number;
}

/** 변경마다 표시할 상자(CSS px, 문서 좌표). prefer 화면의 요소를 먼저, 없으면 다른 화면(추가·삭제). 요소 원본이 없는 변경은 뺀다. */
export function changeBoxes(result: CompareResult, includeMinor: boolean, prefer: 'after' | 'before' = 'after'): QaBox[] {
    const boxes: QaBox[] = [];
    for (const change of result.changes) {
        if (change.severity === 'minor' && !includeMinor)
            continue;
        const other = prefer === 'after' ? 'before' : 'after';
        const side = change[prefer] !== null ? prefer : other;
        const index = change[side];
        const element = index === null ? undefined : result.elements[side][index];
        if (!element)
            continue;
        boxes.push({ change, side, x: element.box.x, y: element.box.y, w: element.box.w, h: element.box.h });
    }
    return boxes;
}

/** 변경 종류별 표시 묶음(색): 추가·삭제·위치·모양·내용 */
export function changeTone(change: Change): 'added' | 'removed' | 'layout' | 'look' | 'content' {
    if (change.type === 'added')
        return 'added';
    if (change.type === 'removed')
        return 'removed';
    if (change.type === 'moved' || change.type === 'resized' || change.type === 'visibility')
        return 'layout';
    if (change.type === 'text' || change.type === 'pixel')
        return 'content';
    return 'look';
}

/** 변경 한 줄 요약 */
export function describeChange(change: Change): string {
    const kind: Record<Change['type'], string> = { added: '추가', removed: '삭제', moved: '이동', resized: '크기', style: '스타일', text: '텍스트', visibility: '가림', 'uncertain-match': '짝 불확실', pixel: '픽셀' };
    const parts = [kind[change.type] + (change.property ? ' ' + change.property : '')];
    if (change.from !== undefined || change.to !== undefined)
        parts.push(String(change.from ?? '') + ' → ' + String(change.to ?? ''));
    if (change.note)
        parts.push(change.note);
    return parts.join(' · ');
}

/** 영역별로 묶은 변경(영역 처음 나온 순서) */
export function groupByRegion(changes: Change[]): [string, Change[]][] {
    const groups = new Map<string, Change[]>();
    for (const change of changes)
        groups.set(change.region ?? '페이지', [...(groups.get(change.region ?? '페이지') ?? []), change]);
    return [...groups];
}

/** 기획 대비 목록 순서: 고칠 것부터 */
export const INTENT_ORDER: IntentCategory[] = ['regressed', 'not-applied', 'still-off', 'intended', 'outside-intent'];

export const INTENT_NAMES: Record<IntentCategory, string> = { regressed: '잘못됨', 'not-applied': '미반영', 'still-off': '여전히 다름', intended: '의도함', 'outside-intent': '기획 밖' };

/** 기획 대비 항목을 분류 순서로 묶는다(빈 분류는 뺀다). 기획 밖은 includeOutside일 때만 */
export function groupByIntent(items: IntentItem[], includeOutside: boolean): [IntentCategory, IntentItem[]][] {
    return INTENT_ORDER.filter(category => includeOutside || category !== 'outside-intent').map(category => [category, items.filter(item => item.category === category)] as [IntentCategory, IntentItem[]]).filter(([, list]) => list.length > 0);
}
