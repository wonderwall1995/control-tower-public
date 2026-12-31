import { useRef, useState } from 'react';
import { plain, ROLE_LABEL } from '@control-tower/shared/safe-room/links.ts';
import type { ContextResult, Intent } from '@control-tower/shared/safe-room/context.ts';
import { api } from './api';
import type { Target } from './Connections';

const INTENT_LABEL: Record<Intent, string> = { current: '현행 규칙', history: '변경 배경', all: '전체' };
const KIND = { 'replaced-by': '로 대체됨', replaces: '을(를) 대체함', basis: '의 근거 작업', cited: '이(가) 적은 번호' } as const;
const ASKS = { person: '사람·역할', time: '시점', duration: '기간', count: '개수', amount: '양' } as const;
const VERDICT = { supported: '근거를 찾았습니다', insufficient_evidence: '근거 부족: 이 질문에 답하는 원문을 찾지 못했습니다', conflict: '충돌: 함께 성립하지 않는 원문이 있습니다' } as const;

/**
 * Ask without a note open (REQ-0014): the same lookup an agent gets from `pnpm safe-room context`. It shows sources
 * only, never a summary; before opening a source it re-reads the note and says so if it changed since the answer.
 */
export default function Ask({ go }: { go: (t: Target) => void }) {
  const [question, setQuestion] = useState('');
  const [intent, setIntent] = useState<Intent>('current');
  const [result, setResult] = useState<ContextResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  async function ask() {
    if (!question.trim()) return;
    const id = ++seq.current;
    setBusy(true); setError(null); setStale(null);
    try { const r = await api.context(question, intent); if (seq.current === id) setResult(r); }
    catch (e) { if (seq.current === id) setError((e as Error).message); }
    finally { if (seq.current === id) setBusy(false); }
  }

  async function open(path: string, anchor: string, quote: string, hash: string | undefined, newTab: boolean) {
    if (hash) {
      const now = await api.note(path).catch(() => null);
      setStale(now && now.hash !== hash ? `${path}가 답을 찾은 뒤 바뀌었습니다. 다시 질문해 현재 원문으로 판정하세요.` : null);
    }
    go({ path, anchor: anchor || undefined, quote: quote ? plain(quote) : undefined, newTab });
  }

  return <section className="sr-ask" aria-label="질문" data-ui-id="safe-room.right.ask" data-ui-info="열린 문서 없이 질문해 근거 원문을 찾기(pnpm safe-room context와 같은 조회)">
    <form onSubmit={e => { e.preventDefault(); void ask(); }}>
      <textarea value={question} rows={2} placeholder="예: TC 서버 코드는 지금 어디에 둬야 해?" onChange={e => setQuestion(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(); } }} aria-label="질문"/>
      <div className="sr-ask-bar">
        {(Object.keys(INTENT_LABEL) as Intent[]).map(i => <button key={i} type="button" aria-pressed={intent === i} onClick={() => setIntent(i)}>{INTENT_LABEL[i]}</button>)}
        <button type="submit" className="sr-ask-go" disabled={busy || !question.trim()}>{busy ? '찾는 중' : '찾기'}</button>
      </div>
      <p className="sr-muted">목적은 이 질문에만 쓰이고, 왼쪽 보기·숨긴 기록 스위치와는 따로입니다. 질문은 언제나 전체 문서에서 찾습니다.</p>
    </form>
    {error && <p className="sr-error" role="alert">{error}</p>}
    {stale && <p className="sr-notice" role="status">{stale}</p>}
    {result && <div className="sr-ask-result">
      <p className="sr-muted">검색어 {result.terms.join(' · ') || '없음'} · {result.basis.head ? `HEAD ${result.basis.head.slice(0, 7)}` : 'Git 정보 없음'}{result.basis.uncommitted.length ? ` · 미커밋 ${result.basis.uncommitted.length}` : ''}</p>
      <h3 data-result={result.result}>{result.result === 'supported' && result.reviewRequired ? '관련 원문을 찾았습니다. 인용을 확인하세요.' : VERDICT[result.result]}</h3>
      {result.asks && <p className="sr-muted">물은 답의 종류: {ASKS[result.asks]}. 인용 줄에 그 답이 있을 때만 근거로 봅니다.</p>}
      {result.missing.length > 0 && <p className="sr-muted">근거가 될 문서에 없는 질문 낱말: {result.missing.join(', ')}</p>}
      {result.diagnostics.map((x, i) => <p key={i} className="sr-muted">진단: {x}</p>)}
      {result.conflicts.map((c, i) => <article key={i} className="sr-conn-item"><header><b>충돌</b> {c.why}</header>
        {c.items.map((x, j) => <button key={j} type="button" className="sr-open" onClick={e => void open(x.path, x.anchor, '', undefined, e.ctrlKey)}>{x.id} 원문</button>)}</article>)}
      {result.evidence.map((e, i) => <article key={i} className="sr-conn-item">
        <header><span className="sr-role">{ROLE_LABEL[e.role]}</span> <b>{e.section}</b>{e.state && <span className="sr-state" data-state={e.state === '유효' ? 'valid' : 'changed'}>{e.state}</span>}</header>
        <small title={e.path}>{e.source !== 'control-tower' ? `원본 ${e.source} · ` : ''}{e.path}:{e.line}</small>
        <p className="sr-excerpt" title={e.clipped ? '화면용 발췌입니다. 원문 열기로 줄 전체를 보세요.' : undefined}>{e.excerpt}</p>
        {e.absent.length > 0 && <p className="sr-notice">인용 줄에 없는 낱말: {e.absent.join(', ')}{e.sectionOnly.length > 0 && ' · 같은 절에서만 발견: ' + e.sectionOnly.join(', ')}</p>}
        {e.keep && <p className="sr-excerpt">유지: {e.keep}</p>}
        {e.state && e.state !== '유효' && e.status && <p className="sr-excerpt">상태: {e.status}</p>}
        <button type="button" className="sr-open" onClick={ev => void open(e.path, e.anchor, e.quote, e.contentHash, ev.ctrlKey)} title="Ctrl+클릭: 새 탭">원문 열기</button>
      </article>)}
      {result.truncated && <p className="sr-muted">근거가 더 있습니다(상위 5개만 표시).</p>}
      {result.history.length > 0 && <><h3>배경</h3>{result.history.map((h, i) => <article key={i} className="sr-conn-item">
        <header><b>{h.of}</b>{KIND[h.kind]}: {h.id} {h.title}</header>
        <button type="button" className="sr-open" onClick={e => void open(h.path, h.anchor, '', undefined, e.ctrlKey)}>원문 열기</button>
      </article>)}</>}
      {result.related.length > 0 && <><h3>관련(근거 아님)</h3>{result.related.map((x, i) => <article key={i} className="sr-conn-item sr-related">
        <header><span className="sr-role">{ROLE_LABEL[x.role]}</span> {x.section}</header>
        <small title={x.path}>{x.why} · {x.path}</small>
        <p className="sr-excerpt">{x.quote}</p>
        <button type="button" className="sr-open" onClick={e => void open(x.path, x.anchor, x.quote, undefined, e.ctrlKey)}>원문 열기</button>
      </article>)}</>}
    </div>}
  </section>;
}
