import { useEffect, useRef, useState } from 'react';
import { candidatesFor, type CaseRef, type TraceReport } from '@control-tower/shared/safe-room/trace.ts';

export function matchesDocument(report: TraceReport, hash: string) {
  return report.hash === hash;
}

export async function trace(body: Record<string, unknown>): Promise<TraceReport> {
  const session = await (await fetch('/api/tc/session')).json();
  if (!session.token) throw Error('TC 설정을 확인하세요.');
  const res = await fetch('/api/tc/trace', { method: 'POST', headers: {
    'content-type': 'application/json', 'x-tc2j-token': session.token,
  }, body: JSON.stringify(body) });
  if (!res.ok) throw Error('원문과 TC가 최신인지 확인하고 새로고침하세요.');
  return res.json();
}

export function caseLink(tc: CaseRef) {
  return <a target="_blank" rel="noopener" href={'/tc?' + new URLSearchParams({ scope: tc.scope, case: tc.id })}>
    {tc.label} · {tc.id} ↗</a>;
}

export type Picked = { path: string; anchor: string; quote: string };
export function Trace({ path, hash, pick, active }: {
  path: string; hash: string; pick?: Picked; active: boolean;
}) {
  const [report, set] = useState<TraceReport>();
  const appliedPick = useRef<Picked | undefined>(undefined);
  const [line, choose] = useState(0);
  const [query, search] = useState('');
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    fail('');
    trace({ action: 'inspect', path }).then(r => {
      if (!live) return;
      set(r);
      if (pick?.path === path && appliedPick.current !== pick) {
        appliedPick.current = pick;
        const matches = r.passages.filter(p => p.anchor === pick.anchor && p.quote.includes(pick.quote));
        choose(matches.length === 1 ? matches[0].line : 0);
      }
    }, e => { if (live) fail(e.message); });
    return () => { live = false; };
  }, [path, pick, revision, active, hash]);
  async function change(action: string, tc: CaseRef & { uid?: string }) {
    wait(true);
    fail('');
    try { set(await trace({ action, path, hash, line, scope: tc.scope, id: tc.id, version: tc.version, uid: tc.uid })); }
    catch (e) { fail((e as Error).message); }
    finally { wait(false); }
  }
  const selected = report?.passages.find(p => p.line === line);
  // This note only (REQ-0051): the list across documents is the 검증 tab's job.
  const impacts = report?.impacts.filter(i => i.path === path) ?? [];
  const confirmed = impacts.filter(i => !i.reasons.length);
  const candidates = report ? candidatesFor(report, selected) : [];
  const row = (tc: TraceReport['cases'][number]) => <div key={JSON.stringify([tc.scope, tc.id])}>
    {caseLink(tc)}<button disabled={busy || !selected} onClick={() => change('bind', tc)}>검증 관계 확정</button></div>;
  return <section className="sr-trace">
    <button disabled={busy} onClick={() => refresh(n => n + 1)}>새로고침</button>
    {error && <p role="alert">{error}</p>}
    {report && !matchesDocument(report, hash) && <p>디스크 변경 후 문서를 다시 열어 주세요.</p>}
    {report && matchesDocument(report, hash) && <>

      {report.warnings.map((w,i) => <p key={i}>{w}</p>)}
      <select aria-label="검증 구절" value={line} onChange={e => choose(Number(e.target.value))}>
        <option value={0}>검증할 구절 선택</option>
        {report.passages.map(p => <option key={p.line} value={p.line}>{p.line} · {p.quote.slice(0,80)}</option>)}
      </select>
      {selected && <><p>{selected.quote}</p>
        {!confirmed.some(i => i.current?.line === line) && <strong>선택 구절에 유효한 검증 연결 없음</strong>}
        <h3>간접 후보 · 공통 ID ({candidates.length})</h3>{candidates.map(row)}
        <input type="search" aria-label="TC 검색" placeholder="Suite 또는 TC ID 검색" value={query} onChange={e => search(e.target.value)}/>
         {query.trim() && report.cases.filter(c => !c.blocked && !candidates.includes(c)
          && !confirmed.some(i => i.current?.line === line && i.id === c.id && i.scope === c.scope) && (c.label + ' ' + c.id).toLowerCase().includes(query.trim().toLowerCase())).map(row)}
      </>}
      <h3>이 문서 확정 {confirmed.length}건 · 재검토 {impacts.length - confirmed.length}건</h3>
      {[...confirmed, ...impacts.filter(i => i.reasons.length)].map(i => {
        const tc = report.cases.find(c => c.id === i.id && c.scope === i.scope);
        return <div key={i.uid}>
          <strong>{i.reasons.join(' · ') || '확정'}</strong>
          <small>{i.current?.line ?? i.line}행</small>
          {tc && tc.version !== i.version && <small>TC 정의 {i.version} → {tc.version}</small>}
          {i.available ? caseLink(i) : <p>{i.label} · {i.id}</p>}
          <p>근거 · {i.raw}</p>
          {i.reasons.includes('TC 이동 후보') && report.cases.filter(c => c.id === i.id && c.version === i.version && !c.blocked)
            .map(c => <div key={c.scope}>이동 후보 · 자동 연결 안 함{caseLink(c)}</div>)}
          {i.current && i.current.raw !== i.raw && <p>현재 같은 위치 · {i.current.raw}</p>}
          {i.reasons.length > 0 && tc && !tc.blocked && selected &&
            <button disabled={busy} onClick={() => change('bind', { ...tc, uid: i.uid })}>선택한 {line}행으로 재확정</button>}
          <button disabled={busy} onClick={() => change('remove', i)}>연결 해제</button>
        </div>;
      })}
      <h3>검증 공백 · 체크 항목 및 요구 ID ({report.gaps.length})</h3>
      {report.gaps.map(p => <button key={p.line} onClick={() => choose(p.line)}>{p.line} · {p.quote}</button>)}
    </>}
  </section>;
}
