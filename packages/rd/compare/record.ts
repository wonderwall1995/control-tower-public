/** 화면 구조 기록 형식. 캡처 SDK와 비교 엔진이 공유하는 계약이다. */
export const SCREEN_RECORD_SCHEMA = 'rusty-design/screen-record';
export const SCREEN_RECORD_VERSION = 1;

/** 그려지는 방식으로 분류한 요소 종류. Rusty-Design 노드 형식과 대응한다. */
export type ElementKind = 'text' | 'image' | 'vector' | 'control' | 'box';

export interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface ElementStyle {
    color: string;
    backgroundColor: string;
    backgroundImage: string;
    fontFamily: string;
    fontSize: string;
    fontWeight: string;
    fontStyle: string;
    lineHeight: string;
    letterSpacing: string;
    textAlign: string;
    textDecoration: string;
    borderWidth: string;
    borderStyle: string;
    borderColor: string;
    borderRadius: string;
    boxShadow: string;
    /** 조상까지 곱한 실효 불투명도 */
    opacity: number;
    zIndex: string;
    /** 대문자 변환 등(uppercase·lowercase·capitalize·none). 이전 기록에는 없다 */
    textTransform?: string;
    /** 안쪽 여백 위 오른쪽 아래 왼쪽(px). 이전 기록에는 없다 */
    padding?: string;
}

export interface RecordedElement {
    index: number;
    /** 기록된 가장 가까운 조상 요소의 index, 없으면 -1 */
    parent: number;
    tag: string;
    role: string;
    kind: ElementKind;
    testId: string | null;
    /** testId를 읽은 속성이 data-testid가 아니면 그 이름(예: data-ui-id) */
    testIdAttribute?: string;
    id: string | null;
    /** body부터의 구조 경로 (tag:nth-of-type) */
    path: string;
    /** 요소가 직접 가진 텍스트. 비교 제외면 null */
    text: string | null;
    /** 접근성 이름(aria-label·title·alt). 아이콘 버튼처럼 텍스트가 없는 요소를 읽고 짝짓는 데 쓴다 */
    name?: string;
    /** 문서 좌표 */
    box: Box;
    /** 조상의 overflow로 잘리는 영역(문서 좌표). 잘리지 않으면 없다 */
    clip?: Box;
    /** 입력 요소의 종류(input type·select·textarea). 색 입력이면 그 색 값도(공개 정보). 비밀번호 등 값은 기록하지 않는다 */
    control?: { type: string; color?: string };
    /** 최상위 레이어(모달 dialog·popover)면 그 ::backdrop 배경색. 문서 순서와 관계없이 맨 위에 그려진다 */
    topLayer?: { backdrop: string };
    style: ElementStyle;
    /** 소유 지도에서 맨 위로 보이는 비율 0~1. 뷰포트 밖이면 null */
    visibleRatio: number | null;
    masked: boolean;
    /** 두 번 찍었을 때 달라진 요소 */
    unstable: boolean;
}

export interface OwnershipMap {
    step: number;
    cols: number;
    rows: number;
    /** 행 우선. 각 점에서 맨 위에 보이는 기록 요소 index, 없으면 -1 */
    cells: number[];
}

export interface ScreenEnvironment {
    userAgent: string;
    viewport: { width: number; height: number };
    devicePixelRatio: number;
    url: string;
}

export interface ScreenRecord {
    schema: typeof SCREEN_RECORD_SCHEMA;
    version: typeof SCREEN_RECORD_VERSION;
    name: string;
    capturedAt: string;
    environment: ScreenEnvironment;
    document: { width: number; height: number; scrollX: number; scrollY: number };
    elements: RecordedElement[];
    ownership: OwnershipMap;
}

const MAX_ELEMENTS = 20000;

/** 외부에서 읽은 기록의 최소 형식을 확인한다. */
export function parseScreenRecord(value: unknown): ScreenRecord {
    if (!value || typeof value !== 'object')
        throw new Error('화면 구조 기록이 객체가 아닙니다.');
    const record = value as Partial<ScreenRecord>;
    if (record.schema !== SCREEN_RECORD_SCHEMA)
        throw new Error('화면 구조 기록 형식이 아닙니다.');
    if (record.version !== SCREEN_RECORD_VERSION)
        throw new Error('지원하지 않는 화면 구조 기록 버전입니다: ' + String(record.version));
    if (typeof record.name !== 'string' || !record.environment || !record.document || !record.ownership)
        throw new Error('화면 구조 기록에 필수 항목이 없습니다.');
    if (!Array.isArray(record.elements) || record.elements.length > MAX_ELEMENTS)
        throw new Error('화면 구조 기록의 요소 목록이 올바르지 않습니다.');
    record.elements.forEach((element, index) => {
        if (!element || element.index !== index || typeof element.path !== 'string' || !element.box || !element.style)
            throw new Error('화면 구조 기록의 요소 ' + index + '가 올바르지 않습니다.');
    });
    const { cols, rows, cells, step } = record.ownership;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || !(step > 0) || !Array.isArray(cells) || cells.length !== cols * rows)
        throw new Error('화면 구조 기록의 소유 지도가 올바르지 않습니다.');
    return record as ScreenRecord;
}
