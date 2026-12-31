import { useEffect, useMemo, useState } from 'react';
import { renderFrameSvg } from '@wonderwall1995/control-tower-rd/core';
import type { DesignDocument, DesignPage } from '@wonderwall1995/control-tower-rd/core';
import { frameCode } from './frameCode.ts';
import type { CodeFormat } from './frameCode.ts';
import { ui } from './ui.ts';

/** 캔버스 도구 바의 모드: 이젤 = 디자인 편집, 코드 = 프레임을 코드로 읽기, QA = 디자인 회귀 리포트 겹쳐 보기. */
export type CanvasMode = 'design' | 'code';

const FORMATS: { id: CodeFormat; label: string; help: string }[] = [
    { id: 'svg', label: 'SVG', help: '렌더링 코드: 어떻게 보여야 하는가' },
    { id: 'xml', label: 'XML', help: '수치·의도 명세: 프레임과 소속 객체의 모든 속성' },
];

/** 코드 화면(읽기 전용). 현재 페이지의 프레임 하나를 렌더링 미리보기와 SVG·XML 코드로 나란히 보여 준다. */
export function CodeView({ doc, page, frameId, onSelectFrame }: {
    doc: DesignDocument;
    page: DesignPage;
    frameId: string | undefined;
    onSelectFrame: (id: string) => void;
}) {
    const [format, setFormat] = useState<CodeFormat>('svg');
    const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
    const frame = page.frames.find(item => item.id === frameId) ?? page.frames[0];
    const code = useMemo(() => frame ? frameCode(doc, page.id, frame.id, format) : '', [doc, page.id, frame, format]);
    const preview = useMemo(() => frame ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderFrameSvg(doc, page.id, frame.id)) : '', [doc, page.id, frame]);
    useEffect(() => setCopied('idle'), [code]);
    if (!frame)
        return <section {...ui('rd.code')} className="rd-code-view" aria-label="코드 보기"><p className="rd-help">프레임이 없습니다.</p></section>;
    const copy = () => { navigator.clipboard.writeText(code).then(() => setCopied('done'), () => setCopied('failed')); };
    const lines = code.split('\n');
    return <section {...ui('rd.code', frame.id)} className="rd-code-view" aria-label="코드 보기">
        <div {...ui('rd.code.bar')} className="rd-code-bar">
            <div role="tablist" aria-label="프레임" className="rd-code-frames">{page.frames.map(item => <button key={item.id} {...ui('rd.code.frame', item.id)} role="tab" aria-selected={item.id === frame.id} onClick={() => onSelectFrame(item.id)}>{item.name}</button>)}</div>
            <div role="group" aria-label="코드 형식" className="rd-code-formats">{FORMATS.map(item => <button key={item.id} {...ui('rd.code.format', item.id)} aria-pressed={format === item.id} title={item.help} onClick={() => setFormat(item.id)}>{item.label}</button>)}</div>
            <button {...ui('rd.code.copy')} className="rd-code-copy" onClick={copy}>{copied === 'done' ? '복사됨' : copied === 'failed' ? '복사 실패' : '코드 복사'}</button>
        </div>
        <div className="rd-code-body">
            <figure {...ui('rd.code.preview')} className="rd-code-preview"><img src={preview} alt={frame.name + ' 렌더링'}/><figcaption>{frame.name} · {frame.width} × {frame.height} · 객체 {page.nodes.filter(node => node.frameId === frame.id).length}개</figcaption></figure>
            <pre {...ui('rd.code.source')} className="rd-code-source" aria-label={format.toUpperCase() + ' 코드'} tabIndex={0}><code>{lines.map((line, index) => <span key={index} className="rd-code-line"><span className="rd-code-no" aria-hidden="true">{index + 1}</span>{line + '\n'}</span>)}</code></pre>
        </div>
    </section>;
}
