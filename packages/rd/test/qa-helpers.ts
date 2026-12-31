import type { ElementStyle, RecordedElement, ScreenRecord } from '../compare/index.ts';

export const baseStyle: ElementStyle = {
    color: 'rgb(17, 17, 17)', backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none', fontFamily: 'Arial', fontSize: '16px',
    fontWeight: '400', fontStyle: 'normal', lineHeight: '24px', letterSpacing: 'normal', textAlign: 'start', textDecoration: 'none',
    borderWidth: '0px 0px 0px 0px', borderStyle: 'none none none none', borderColor: 'rgb(17, 17, 17) rgb(17, 17, 17) rgb(17, 17, 17) rgb(17, 17, 17)',
    borderRadius: '0px 0px 0px 0px', boxShadow: 'none', opacity: 1, zIndex: 'auto',
};

export function element(index: number, patch: Partial<RecordedElement> = {}): RecordedElement {
    return {
        index, parent: -1, tag: 'div', role: '', kind: 'box', testId: null, id: null, path: 'body>div:' + (index + 1), text: '',
        box: { x: 0, y: index * 50, w: 100, h: 40 }, style: { ...baseStyle }, visibleRatio: 1, masked: false, unstable: false, ...patch,
    };
}

export function record(name: string, elements: RecordedElement[], viewport = { width: 1440, height: 900 }): ScreenRecord {
    return {
        schema: 'rusty-design/screen-record', version: 1, name, capturedAt: '2026-12-12T00:00:00.000Z',
        environment: { userAgent: 'test', viewport, devicePixelRatio: 1, url: 'http://127.0.0.1/' + name },
        document: { width: viewport.width, height: viewport.height, scrollX: 0, scrollY: 0 },
        elements, ownership: { step: 8, cols: 1, rows: 1, cells: [-1] },
    };
}
