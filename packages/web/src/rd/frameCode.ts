import { renderFrameSvg } from '@wonderwall1995/control-tower-rd/core';
import type { DesignDocument } from '@wonderwall1995/control-tower-rd/core';
import { serializeFrameXml } from './documentExport.ts';

export type CodeFormat = 'svg' | 'xml';

/**
 * 한 줄로 생성된 XML·SVG를 읽기 좋게 들여 쓴다(표시용). 값이 이미 이스케이프된 생성기 출력을 전제로 한다.
 * 태그 사이의 공백만 있는 텍스트는 버리고, 텍스트 하나만 가진 요소는 한 줄에 둔다.
 */
export function formatMarkup(source: string, indent = '  '): string {
    const tokens = source.match(/<[^>]+>|[^<]+/gu) ?? [];
    const lines: string[] = [];
    let depth = 0;
    const pad = () => indent.repeat(Math.max(0, depth));
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index]!, next = tokens[index + 1], after = tokens[index + 2];
        if (token.startsWith('</')) { depth--; lines.push(pad() + token); continue; }
        if (!token.startsWith('<')) { if (token.trim()) lines.push(pad() + token); continue; }
        const leaf = token.endsWith('/>') || token.startsWith('<?') || token.startsWith('<!');
        if (!leaf && next !== undefined && !next.startsWith('<') && after?.startsWith('</')) { lines.push(pad() + token + next + after); index += 2; continue; }
        if (!leaf && next?.startsWith('</')) { lines.push(pad() + token + next); index += 1; continue; }
        lines.push(pad() + token);
        if (!leaf) depth++;
    }
    return lines.join('\n');
}

/** 프레임 하나를 코드로: SVG는 렌더링(어떻게 보이는가), XML은 수치·의도 명세(무슨 값인가). */
export function frameCode(document: DesignDocument, pageId: string, frameId: string, format: CodeFormat): string {
    return formatMarkup(format === 'svg' ? renderFrameSvg(document, pageId, frameId) : serializeFrameXml(document, pageId, frameId));
}
