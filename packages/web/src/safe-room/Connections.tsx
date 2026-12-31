import { useState } from 'react';
import type { NoteKind } from '@control-tower/shared/safe-room/links.ts';
import type { ConnectResult, DecisionRef, Involved } from '@control-tower/shared/safe-room/passages.ts';

/** context: the quote with text around it, to find the right copy when the wording repeats. */
export type Target = { path: string; anchor?: string; quote?: string; context?: string; newTab?: boolean };

const KIND: Record<NoteKind, string> = { ct: 'CT', tc: 'TC', memo: '메모' };
const WHY: Record<Involved['why'], string> = { section: '같은 표현이 이 결정 절에 있음', cited: '같은 표현이 있는 구절에 함께 적힘', basis: '같은 표현이 있는 작업을 근거로 적은 결정' };
const SHOWN = 5;
const short = (text: string, max = 60) => text.length > max ? text.slice(0, max) : text;

function State({ d }: { d: DecisionRef }) {
  return d.state ? <span className="sr-state" data-state={d.state === '유효' ? 'valid' : 'changed'}>{d.state}</span> : null;
}

function Open({ label, target, go }: { label: string; target: Target; go: (t: Target) => void }) {
  return <button type="button" className="sr-open" onClick={e => go({ ...target, newTab: e.ctrlKey || e.metaKey })} title="Ctrl+클릭: 새 탭">{label}</button>;
}

/**
 * What a selected phrase connects to, in the order the proposal asks for: the same wording, the decisions it touches
 * with their state, what replaced them, and the tasks named as 근거. Each item says why it is here and opens the original.
 */
export default function Connections({ query, from, fromTitle, result, error, loading, go, back, close, search }: {
  query: string; from: string; fromTitle: string; result: ConnectResult | null; error: string | null; loading: boolean;
  go: (t: Target) => void; back: () => void; close: () => void; search: (q: string) => void;
}) {
  const [all, setAll] = useState(false);
  const matches = result ? (all ? result.matches : result.matches.slice(0, SHOWN)) : [];
  const empty = result && !result.total && !result.decisions.length && !result.candidates.length;
  const [showCandidates, setShowCandidates] = useState(false);
  const decisionTarget = (d: DecisionRef): Target => ({ path: d.path, anchor: d.anchor, quote: d.status ? '상태: ' + short(d.status) : undefined });
  return <section className="sr-conn" aria-label="연결 보기" data-ui-id="safe-room.right.connect" data-ui-info="선택한 구절의 같은 표현·관련 결정·대체·근거 작업">
    <div className="sr-conn-bar">
      <button type="button" onClick={close} title="결과를 닫고 폴더 지도를 다시 봅니다 (Esc)">‹ 폴더 지도로</button>
      <button type="button" onClick={back} title="읽던 문서와 위치로 돌아갑니다">원래 문장으로</button>
    </div>
    <p className="sr-conn-head"><span title={from}>{fromTitle}</span> · <q>{query}</q></p>
    {loading && <p className="sr-muted">찾는 중</p>}
    {error && <p className="sr-error" role="alert">{error}</p>}
    {empty && <div className="sr-conn-section">
      <h3>확인된 연결 없음</h3>
      <p className="sr-muted">이 표현이 문자 그대로 나오는 다른 구절도, 이어지는 결정도 없습니다. 비슷한 표현은 전체 검색으로 찾아보세요.</p>
      <button type="button" className="sr-open" onClick={() => search(query)}>전체 검색으로</button>
    </div>}
    {result && result.total > 0 && <div className="sr-conn-section">
      <h3>같은 표현 <span>{result.total}</span></h3>
      {result.inSource > 0 && <p className="sr-muted">출발 문서 안의 같은 표현 {result.inSource}곳은 목록에서 뺐습니다.</p>}
      {matches.map((m, i) => <article key={i} className="sr-conn-item">
        <header>
          {m.decision ? <><b>{m.decision.id}</b> {m.decision.title} <State d={m.decision}/></> : <b>{m.title}</b>}
        </header>
        <small title={m.path}><span className="sr-kind-label" data-kind={m.kind}>{KIND[m.kind]}</span> {m.path}{m.trail.length > 1 ? ` › ${m.trail.at(-1)}` : ''}</small>
        <p className="sr-excerpt">{m.excerpt.slice(0, m.at)}<mark>{m.excerpt.slice(m.at, m.at + m.length)}</mark>{m.excerpt.slice(m.at + m.length)}</p>
        <Open label="원문 열기" target={{ path: m.path, anchor: m.anchor, quote: m.excerpt.slice(m.at, m.at + m.length), context: m.excerpt.slice(Math.max(0, m.at - 30), m.at + m.length + 30).replace(/^…|…$/g, '') }} go={go}/>
      </article>)}
      {result.matches.length > SHOWN && <button type="button" className="sr-more" onClick={() => setAll(!all)}>{all ? '접기' : `${result.matches.length - SHOWN}곳 더 보기`}</button>}
      {result.total > result.matches.length && <button type="button" className="sr-more" onClick={() => search(query)}>모두 {result.total}곳: 전체 검색에서 보기</button>}
    </div>}
    {result && result.decisions.length > 0 && <div className="sr-conn-section">
      <h3>근거 결정 <span>{result.decisions.length}</span></h3>
      {result.decisions.map(d => <article key={d.key} className="sr-conn-item">
        <header><b>{d.id}</b> {d.title} <State d={d}/>{d.form === 'dated' && <span className="sr-state" data-state="changed" title="DEC 번호 없는 예전 날짜형 결정: 상태를 아직 분류하지 않았습니다">날짜형</span>}</header>
        <small>{WHY[d.why]}</small>
        {d.state !== '유효' && d.status && <p className="sr-excerpt">상태: {d.status}</p>}
        <Open label="원문 열기" target={decisionTarget(d)} go={go}/>
      </article>)}
    </div>}
    {result && result.candidates.length > 0 && <div className="sr-conn-section sr-candidates">
      <h3>함께 적힌 결정 <span>후보 {result.candidates.length}</span></h3>
      <p className="sr-muted">근거가 아닙니다. 같은 구절이나 같은 작업에 함께 적혔을 뿐이라, 대체·근거 작업으로 이어 보지 않습니다.</p>
      {!showCandidates ? <button type="button" className="sr-more" onClick={() => setShowCandidates(true)}>후보 보기</button>
        : result.candidates.map(d => <article key={d.key} className="sr-conn-item">
          <header><b>{d.id}</b> {d.title} <State d={d}/></header>
          <small>{WHY[d.why]} · 문서 {d.notes}곳</small>
          <Open label="원문 열기" target={decisionTarget(d)} go={go}/>
        </article>)}
    </div>}
    {result && result.changes.length > 0 && <div className="sr-conn-section">
      <h3>무엇이 바뀌었나 <span>{result.changes.length}</span></h3>
      {result.changes.map(c => <article key={c.by.key + '>' + c.replaces.key} className="sr-conn-item">
        <header><b>{c.by.id}</b> {c.by.title} <State d={c.by}/></header>
        <small>{c.replaces.id}({c.replaces.title})를 대체</small>
        <p className="sr-excerpt">대체 대상: {c.line}</p>
        <Open label="근거 보기" target={{ path: c.by.path, anchor: c.by.anchor, quote: '대체 대상: ' + short(c.line) }} go={go}/>
      </article>)}
    </div>}
    {result && result.tasks.length > 0 && <div className="sr-conn-section">
      <h3>관련 작업 <span>{result.tasks.length}</span></h3>
      {result.tasks.map(t => <article key={t.path} className="sr-conn-item">
        <header><b>{t.title}</b></header>
        <small>{t.via.id}에서 근거로 명시</small>
        <Open label="원문 열기" target={{ path: t.path }} go={go}/>
      </article>)}
    </div>}
  </section>;
}
