import { useEffect, useRef, useState } from 'react';
import { defaultOutputName, outputExtension } from './outputName.ts';
import type { OutputFormat, OutputKind } from './outputName.ts';
import { ui } from './ui.ts';

export function FileDialog({ kind, title, pageName, pageCount, busy, onConfirm, onCancel }: { kind: OutputKind; title: string; pageName: string; pageCount: number; busy: boolean; onConfirm: (name: string, format: OutputFormat) => Promise<void>; onCancel: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null);
    const [name, setName] = useState(() => defaultOutputName(title)), [error, setError] = useState('');
    const [format, setFormat] = useState<OutputFormat>('json');
    useEffect(() => {
        const element = dialog.current;
        element?.showModal();
        input.current?.focus(); input.current?.select();
        return () => element?.close();
    }, []);
    return <dialog {...ui('rd.file-dialog')} ref={dialog} className="rd-file-dialog" aria-labelledby="rd-file-dialog-title" onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
        <form onSubmit={event => { event.preventDefault(); if (busy) return; setError(''); void onConfirm(name, format).catch(reason => setError(reason instanceof Error ? reason.message : '파일을 생성하지 못했습니다.')); }}>
            <h2 id="rd-file-dialog-title">{({ source: '페이지 저장', spec: '명세 내보내기', bundle: '전체 출력' })[kind]}</h2>
            <p className="rd-file-scope">{kind === 'source' ? '선택한 페이지 · ' + pageName : '모든 페이지 · ' + pageCount + '개'}</p>
            {kind !== 'bundle' && <label {...ui('rd.file-dialog.format')} className="rd-field"><span>형식</span><select aria-label="저장 형식" value={format} disabled={busy} onChange={event => { setFormat(event.target.value as OutputFormat); setError(''); }}><option value="png">PNG{kind === 'spec' ? ' · 페이지별 ZIP' : ' (.png)'}</option><option value="svg">SVG{kind === 'spec' ? ' · 페이지별 ZIP' : ' (.svg)'}</option><option value="xml">XML (.xml)</option><option value="json">JSON (.json)</option></select></label>}
            <label {...ui('rd.file-dialog.name')} className="rd-field"><span>파일 이름</span><div className="rd-output-name"><input ref={input} aria-label="파일 이름" value={name} maxLength={200} aria-invalid={Boolean(error)} aria-describedby={error ? 'rd-file-error' : 'rd-file-help'} disabled={busy} onChange={event => { setName(event.target.value); setError(''); }}/><span>{outputExtension(kind, format)}</span></div></label>
            <p id="rd-file-help">{kind === 'spec' && (format === 'png' || format === 'svg') ? '페이지별 이미지와 전체 명세(JSON·XML·Markdown)를 ZIP으로 저장합니다.' : kind === 'source' && (format === 'png' || format === 'svg') ? '현재 페이지 전체를 이미지로 저장합니다. 다시 열어 편집하려면 JSON을 사용하세요.' : format === 'xml' && kind !== 'bundle' ? '모든 객체 속성과 공통 설정을 XML로 저장합니다. 앱에서 다시 열려면 JSON을 사용하세요.' : '파일 이름을 문서 이름에도 사용합니다. 모든 객체 속성과 공통 설정을 포함합니다.'}</p>
            {error && <p id="rd-file-error" role="alert">{error}</p>}
            <div className="rd-file-actions"><button {...ui('rd.file-dialog.cancel')} type="button" disabled={busy} onClick={onCancel}>취소</button><button {...ui('rd.file-dialog.confirm')} type="submit" className="rd-primary" disabled={busy}>{busy ? '생성 중…' : kind === 'source' ? '저장' : '내보내기'}</button></div>
        </form>
    </dialog>;
}
