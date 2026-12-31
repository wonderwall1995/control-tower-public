import type { ReasonLink } from '@control-tower/shared/safe-room/reasons.ts';
import type { NoteSummary } from './api';
import { related, type Trail } from './graph';
import type { Pin } from './formatMarkdown';

const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The two docs-view panels: what the picked note holds (tags, pins) and an ERD of the notes tied to it. */
export function RelationPanels({ id, notes, reasons, pins, onGo, trail, setTrail }: {
  id: string | null; notes: NoteSummary[]; reasons: ReasonLink[]; pins: Pin[]; onGo: (path: string) => void;
  trail: Trail; setTrail: (trail: Trail) => void;
}) {
  // Steps through the notes selected so far, skipping ones filtered out, renamed or deleted.
  const known = (path: string) => notes.some(n => n.path === path);
  const back = trail.list.slice(0, Math.max(0, trail.at)).findLastIndex(known);
  const forward = trail.list.findIndex((path, i) => i > trail.at && known(path));
  const step = (at: number) => { setTrail({ list: trail.list, at }); onGo(trail.list[at]!); };
  const arrow = (label: string, sign: string, at: number) => <button type="button" aria-label={label} disabled={at < 0}
    title={at < 0 ? label : label + ': ' + trail.list[at]} onClick={() => step(at)}>{sign}</button>;
  const note = notes.find(n => n.path === id);
  const mine = pins.filter(p => p.path === id);
  const rows = note ? related(note.path, notes, reasons) : [];
  const top = rows[0]?.score ?? 1;
  return <>
    <div className="sr-legend-panel sr-legend-top sr-doc-panel">
      <strong>태그·핀</strong>
      {!note ? <span>문서를 선택하면 태그와 핀이 나옵니다.</span> : <>
        <details className="sr-fold sr-chip-tag">
          <summary>태그 보이기 <em>{note.tags.length}</em></summary>
          <ul>{note.tags.map(t => <li key={t}>#{t}</li>)}</ul>
        </details>
        <details className="sr-fold sr-chip-pin">
          <summary>핀 보이기 <em>{mine.length}</em></summary>
          <ul>{mine.map(p => <li key={p.origin + p.line + p.quote} title={p.quote}>{p.quote}</li>)}</ul>
        </details>
      </>}
    </div>
    <div className="sr-legend-panel sr-legend-bottom sr-erd" role="region" aria-label="관계 다이어그램">
      <div className="sr-trail">
        <strong>점수 계산</strong>
        {arrow('이전에 본 문서', '<', back)}
        {arrow('다음에 본 문서', '>', forward)}
      </div>
      {!note ? <div>문서 노드를 눌러 선택하세요.</div> : <>
        <div className="sr-entity sr-entity-root">
          <b title={note.path}>{name(note.path)}</b>
          <small>{note.path.slice(0, -name(note.path).length - 1) || '루트'}</small>
        </div>
        {!rows.length ? <div>이어진 문서가 없습니다.</div> : <ol className="sr-erd-rows">
          {rows.map(r => <li key={r.path}>
            <button type="button" className="sr-entity" title={r.path + ' 노드로 이동'} onClick={() => onGo(r.path)}>
              <b>{name(r.path)}<em>{r.score}</em></b>
              <i aria-hidden="true" style={{ width: `calc(${r.score / top * 100}% - 10px)` }}/>
              <small>{[r.reasons && '이유 ' + r.reasons, r.links && '링크 ' + r.links, r.tags && '태그 ' + r.tags].filter(Boolean).join(' · ')}</small>
            </button>
          </li>)}
        </ol>}
      </>}
    </div>
  </>;
}
