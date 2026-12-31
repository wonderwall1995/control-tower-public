import { renderFrameSvg, renderPageSvg, exportSpecification, serializeDocument, frameFilename, createZip, WORKSPACE } from '@wonderwall1995/control-tower-rd/core';
import type { DesignDocument } from '@wonderwall1995/control-tower-rd/core';
import { exportDocument, serializeDocumentXml } from './documentExport.ts';
import type { OutputFormat, OutputKind } from './outputName.ts';
export function downloadFile(name: string, body: string | Blob, type = 'text/plain;charset=utf-8'): void {
    const url = URL.createObjectURL(typeof body === 'string' ? new Blob([body], { type }) : body);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function rasterizeSvg(svg: string, width: number, height: number): Promise<Blob> {
    await document.fonts.ready;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const canvas = document.createElement('canvas');
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context)
            throw new Error('PNG를 만들 수 없습니다.');
        context.drawImage(image, 0, 0);
        return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 생성 실패')), 'image/png'));
    }
    finally {
        URL.revokeObjectURL(url);
        canvas.width = 0; canvas.height = 0;
    }
}
export async function createPng(doc: DesignDocument, pageId: string, frameId: string): Promise<Blob> {
    const frame = doc.pages.find(page => page.id === pageId)?.frames.find(frame => frame.id === frameId);
    if (!frame) throw new Error('프레임이 없습니다.');
    return rasterizeSvg(renderFrameSvg(doc, pageId, frameId), frame.width, frame.height);
}
export async function createPagePng(doc: DesignDocument, pageId: string): Promise<Blob> {
    return rasterizeSvg(renderPageSvg(doc, pageId), WORKSPACE.width, WORKSPACE.height);
}
async function specificationImages(doc: DesignDocument, format: 'png' | 'svg'): Promise<Blob> {
    const encoder = new TextEncoder();
    const pageFile = (index: number) => 'page-' + String(index + 1).padStart(2, '0') + '.' + format;
    const markdown = exportSpecification(doc).split('\n').filter(line => !line.startsWith('![프레임 미리보기](./') && !line.startsWith('[SVG 원본](./')).join('\n') + '\n\n## 페이지 이미지\n\n' + doc.pages.map((_, index) => '- [페이지 ' + (index + 1) + '](' + pageFile(index) + ')').join('\n');
    const entries = [
        { name: 'specification.json', data: encoder.encode(serializeDocument(doc)) },
        { name: 'specification.xml', data: encoder.encode(serializeDocumentXml(doc)) },
        { name: 'specification.md', data: encoder.encode(markdown) },
    ];
    let bytes = entries.reduce((size, entry) => size + entry.data.length, 0);
    for (const [index, page] of doc.pages.entries()) {
        const data = format === 'svg' ? encoder.encode(renderPageSvg(doc, page.id)) : new Uint8Array(await (await createPagePng(doc, page.id)).arrayBuffer());
        bytes += data.length;
        if (bytes > 128000000) throw new Error('ZIP은 128MB 이하여야 합니다.');
        entries.push({ name: pageFile(index), data });
    }
    return new Blob([createZip(entries)], { type: 'application/zip' });
}
/** 일반 저장은 선택 페이지 하나, 명세는 전체 페이지. 이미지 명세는 전체 데이터와 함께 ZIP으로 전달한다. */
export async function createDocumentOutput(document: DesignDocument, pageId: string, kind: OutputKind, format: OutputFormat): Promise<{ body: string | Blob; mime: string }> {
    const doc = exportDocument(document, kind === 'source' ? pageId : undefined);
    if (kind === 'bundle') return { body: await exportBundle(doc), mime: 'application/zip' };
    if (format === 'json') return { body: serializeDocument(doc), mime: 'application/json' };
    if (format === 'xml') return { body: serializeDocumentXml(doc), mime: 'application/xml;charset=utf-8' };
    if (kind === 'spec') return { body: await specificationImages(doc, format), mime: 'application/zip' };
    const page = doc.pages[0]!;
    return format === 'svg' ? { body: renderPageSvg(doc, page.id), mime: 'image/svg+xml' } : { body: await createPagePng(doc, page.id), mime: 'image/png' };
}
export async function exportBundle(doc: DesignDocument): Promise<Blob> {
    const encoder = new TextEncoder();
    const entries = [{ name: 'design-spec.md', data: encoder.encode(exportSpecification(doc)) }, { name: 'design.rusty.json', data: encoder.encode(serializeDocument(doc)) }];
    for (const [pageIndex, page] of doc.pages.entries())
        for (const [frameIndex, frame] of page.frames.entries()) {
            const file = frameFilename(pageIndex, frameIndex, frame);
            entries.push({ name: file + '.md', data: encoder.encode(exportSpecification(doc, page.id, frame.id)) }, { name: file + '.svg', data: encoder.encode(renderFrameSvg(doc, page.id, frame.id)) }, { name: file + '.png', data: new Uint8Array(await (await createPng(doc, page.id, frame.id)).arrayBuffer()) });
        }
    return new Blob([createZip(entries)], { type: 'application/zip' });
}
