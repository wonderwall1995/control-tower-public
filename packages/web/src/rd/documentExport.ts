import { validateDocument } from '@wonderwall1995/control-tower-rd/core';
import type { DesignDocument } from '@wonderwall1995/control-tower-rd/core';

/** pageId가 지정됐으면 그 페이지 하나와 공통 설정만 담고, 원본은 변경하지 않는다. */
export function exportDocument(document: DesignDocument, pageId?: string): DesignDocument {
    const doc = validateDocument(document);
    if (pageId === undefined) return doc;
    const page = doc.pages.find(item => item.id === pageId);
    if (!page) throw new Error('저장할 페이지가 없습니다.');
    return { ...doc, pages: [page] };
}
const escapeXml = (value: string): string => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;').replace(/'/gu, '&apos;');
const items: Record<string, string> = { pages: 'page', frames: 'frame', nodes: 'node', points: 'point', colors: 'color' };
function xmlValue(name: string, value: unknown): string {
    if (value === undefined) return '';
    if (Array.isArray(value)) return '<' + name + ' type="array">' + value.map((item: unknown) => xmlValue(items[name] ?? 'value', item)).join('') + '</' + name + '>';
    if (value !== null && typeof value === 'object') return '<' + name + ' type="object">' + Object.entries(value).map(([key, item]: [string, unknown]) => xmlValue(key, item)).join('') + '</' + name + '>';
    if (typeof value === 'string') {
        const encoded = [...value].some(char => {
            const point = char.codePointAt(0)!;
            return point === 13 || !(point === 9 || point === 10 || (point >= 32 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) || point >= 0x10000);
        });
        const text = encoded ? JSON.stringify(value).replace(/[\ufffe\uffff]/gu, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')) : value;
        return '<' + name + ' type="string"' + (encoded ? ' encoding="json"' : '') + '>' + escapeXml(text) + '</' + name + '>';
    }
    if (typeof value === 'number' || typeof value === 'boolean') return '<' + name + ' type="' + typeof value + '">' + String(value) + '</' + name + '>';
    throw new Error('XML로 저장할 수 없는 값입니다.');
}
/** 프레임 하나의 XML: 프레임 속성, 소속 페이지 식별, 소속 객체(프레임 기준 좌표). 페이지 직속 객체는 넣지 않는다. */
export function serializeFrameXml(document: DesignDocument, pageId: string, frameId: string): string {
    const doc = validateDocument(document);
    const page = doc.pages.find(item => item.id === pageId), frame = page?.frames.find(item => item.id === frameId);
    if (!page || !frame) throw new Error('프레임이 없습니다.');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + xmlValue('frame', { ...frame, page: { id: page.id, name: page.name }, nodes: page.nodes.filter(node => node.frameId === frame.id) });
}
/** 타입을 명시한 XML. 색·글꼴·경로 핸들·그림자·계층·공통 설정을 모두 포함한다. */
export function serializeDocumentXml(document: DesignDocument): string {
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + xmlValue('rusty-design', validateDocument(document));
}
