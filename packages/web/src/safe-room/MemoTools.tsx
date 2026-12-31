import { useState } from 'react';
import { LINKS_NOTE, MEMO_DIR } from '@control-tower/shared/safe-room/links.ts';
import { relationLabel, relationLabels, type Relation, MAX_REASON, type LinkEnd, type ReasonLink } from '@control-tower/shared/safe-room/reasons.ts';
import type { Target } from './Connections';
import Modal from './Modal';

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1, -3);

/** Names a memo, new (`current` empty) or renamed. Links point at the file name, so it is chosen here and not typed into the text. */
export function MemoDialog({ taken, current, onClose, onDone }: { taken: ReadonlySet<string>; current?: string; onClose: () => void; onDone: (name: string) => void }) {
  const dir = current ? current.slice(0, current.lastIndexOf('/') + 1) : MEMO_DIR;
  const [text, setText] = useState(current ? nameOf(current) : '');
  const name = text.trim().replace(/\.md$/i, ''), path = `${dir}${name}.md`;
  const used = [...taken].some(p => p !== current && p.toLowerCase() === path.toLowerCase());
  const problem = path === LINKS_NOTE ? '연결 이유 전용 이름입니다.' : used ? '같은 이름의 메모가 있습니다.' : /[<>:"|?*\\/]/.test(name) ? '쓸 수 없는 글자: < > : " | ? * \\ /' : '';
  return <Modal title={current ? '메모 이름 바꾸기' : '새 메모'} onClose={onClose}>
    <form onSubmit={e => { e.preventDefault(); if (name && !problem && path !== current) onDone(name); }}>
      <label className="sr-field">이름<input autoFocus value={text} maxLength={100} placeholder="예: insight003" onChange={e => setText(e.target.value)} data-ui-id="safe-room.memo.name" data-ui-info="메모 이름(파일 이름과 제목)"/></label>
      <p className="sr-muted">{problem || `${dir}${name || '…'}.md`}{current && !problem ? ' · 다른 메모의 링크도 함께 고칩니다.' : ''}</p>
      <div className="sr-modal-actions"><button type="submit" disabled={!name || !!problem || path === current}>{current ? '바꾸기' : '만들기'}</button></div>
    </form>
  </Modal>;
}

/** Asks once before a memo is deleted; says what cannot be undone. */
export function DeleteDialog({ path, links, committed, onClose, onDelete }: { path: string; links: number; committed: boolean; onClose: () => void; onDelete: () => void }) {
  return <Modal title={nameOf(path)} onClose={onClose}>
    <p>정말 삭제합니까?</p>
    {!committed && <p className="sr-muted">커밋한 적이 없는 메모라 삭제하면 되돌릴 수 없습니다.</p>}
    {links > 0 && <p className="sr-muted">이 메모를 가리키는 문서가 {links}개 있습니다. 그 링크는 끊어집니다.</p>}
    <div className="sr-modal-actions">
      <button type="button" className="sr-danger" onClick={onDelete} data-ui-id="safe-room.memo.delete" data-ui-info="메모 삭제 확정">삭제</button>
      <button type="button" className="sr-plain" autoFocus onClick={onClose}>취소</button>
    </div>
  </Modal>;
}

/** The two passages and the one thing worth keeping: why I joined them. */
export function ReasonDialog({ from, to, onClose, onSave }: { from: LinkEnd; to: LinkEnd; onClose: () => void; onSave: (reason: string, kind: Relation, reverse: boolean) => void }) {
  const [kind, setKind] = useState<Relation>('related');
  const [reverse, setReverse] = useState(false);
  const [reason, setReason] = useState('');
  const end = (e: LinkEnd) => <div className="sr-conn-item"><small>{e.path}</small><p className="sr-excerpt">{e.quote}</p></div>;
  return <Modal title="두 구절 잇기" onClose={onClose}>
    <form onSubmit={e => { e.preventDefault(); if (reason.trim()) onSave(reason.trim(), kind, reverse); }}>
      {end(reverse ? to : from)}
      <label className="sr-field">위 구절이 아래 구절과 맺는 관계
        <select aria-label="구절 관계" value={kind} onChange={e => setKind(e.target.value as Relation)}>
          {(Object.keys(relationLabels) as Relation[]).map(k => <option key={k} value={k}>{relationLabels[k][0]}</option>)}
        </select>
      </label>
      <button type="button" onClick={() => setReverse(!reverse)}>위아래 바꾸기</button>
      {end(reverse ? from : to)}
      {kind === 'supersedes' && <small>새 규칙을 위에, 대체되는 옛 규칙을 아래에 두세요.</small>}
      <label className="sr-field">왜 이었나요?<input autoFocus value={reason} maxLength={MAX_REASON} placeholder="예: 같은 증상을 봤지만 원인이 달랐다" onChange={e => setReason(e.target.value)} data-ui-id="safe-room.reason.text" data-ui-info="두 구절을 이은 이유"/></label>
      <p className="sr-muted">나중에 떠올릴 만한 말로 적으면 그 말로 다시 찾을 수 있습니다. data/safe-room/연결.md에 저장됩니다.</p>
      <div className="sr-modal-actions"><button type="submit" disabled={!reason.trim()}>잇기</button></div>
    </form>
  </Modal>;
}

const STATE = { ok: '', ambiguous: '같은 구절이 여러 곳에 있음', revised: '원문 버전 변경 · 구절은 남아 있음', changed: '연결한 위치에서 구절을 찾을 수 없음', missing: '문서가 없음' } as const;

/** The reasons that join this note to others, each opening the other passage. */
export function Reasons({ path, reasons, go }: { path: string; reasons: ReasonLink[]; go: (t: Target) => void }) {
  const mine = reasons.filter(r => r.from.path === path || r.to.path === path);
  return <section data-ui-id="safe-room.right.reasons" data-ui-info="이 문서의 구절을 다른 구절과 이은 이유"><h3>연결 이유 <span>{mine.length}</span></h3>
    {!mine.length && <p className="sr-muted">본문의 구절을 고르고 "잇기"를 누르면 다른 구절과 이을 수 있습니다.</p>}
    {mine.flatMap(r => {
      const ends = r.from.path === r.to.path ? [r.from, r.to] : [r.from.path === path ? r.to : r.from];
      return ends.map(other => ({ link: r, other, here: other === r.from ? r.to : r.from }));
    }).map(({ link, other, here }, i) => {
      const { reason, date, relation } = link;
      return <article key={i} className="sr-conn-item"><header><b>{relationLabel(link, other === link.from)} · {reason}</b></header>
        <small>{relation ? (relation.origin === 'manual' ? '직접 선택' : '로컬 추천') + ' · 사용자 확인' : '제안·확인 주체 미상'}</small>
        {link.cycle && <small role="alert">대체 순환 · 검토 필요</small>}
        {relation?.kind === 'conflicts' && <small>충돌 기록 · 검토 필요</small>}
        {here.state !== 'ok' && <small>현재 문서 · {STATE[here.state]}</small>}
        <details><summary>현재 구절과 확인한 버전</summary>
          <p>{here.quote}</p>
          {[here, other].map((e, j) => <small key={j} style={{overflowWrap:'anywhere'}}>{e.path}#{e.anchor} · {e.hash ?? '버전 미상'}</small>)}
        </details>
        <small>{other.path}{date ? ` · ${date}` : ''}</small>
        <p className="sr-excerpt">{other.quote}</p>
        {other.state !== 'ok' && <small>{STATE[other.state]}</small>}
        {other.state !== 'missing' && <button type="button" className="sr-open" title="Ctrl+클릭: 새 탭" onClick={e => go({ path: other.path, anchor: other.anchor || undefined, quote: other.quote, newTab: e.ctrlKey || e.metaKey })}>원문 열기</button>}
      </article>;
    })}
  </section>;
}
