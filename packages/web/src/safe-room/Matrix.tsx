import { useEffect, useMemo, useState } from 'react';
import { candidatesFor, type CaseRef, type Impact, type Passage, type TraceReport } from '@control-tower/shared/safe-room/trace.ts';
import { caseLink, matchesDocument, trace, type Picked } from './Trace';

type Row = {
  path: string;
  passage?: Passage;
  impact?: Impact;
  candidate?: CaseRef;
  gap?: boolean;
};

function rowsFor(report: TraceReport, path: string, global: boolean): Row[] {
  if (global) return report.impacts.filter(i => i.reasons.length).map(impact =>
    ({ path: impact.path, passage: impact.current, impact }));
  const rows: Row[] = [];
  const links = report.impacts.filter(i => i.path === path);
  for (const passage of report.passages) {
    const related = links.filter(i => i.current?.line === passage.line);
    if (!passage.requirement && !related.length) continue;
    for (const impact of related) rows.push({ path, passage, impact });
    for (const candidate of candidatesFor(report, passage)) {
      if (!related.some(i => i.id === candidate.id && i.scope === candidate.scope))
        rows.push({ path, passage, candidate });
    }
    if (report.gaps.some(p => p.line === passage.line)) rows.push({ path, passage, gap: true });
  }
  for (const impact of links.filter(i => !i.current)) rows.push({ path, impact });
  return rows;
}

export function Matrix({ path, hash, open, inspect }: {
  path?: string;
  hash?: string;
  open: (target: Picked) => void;
  inspect: (target: Picked) => void;
}) {
  const [global, setGlobal] = useState(!path);
  const [suite, setSuite] = useState('');
  const [query, search] = useState('');
  const [revision, refresh] = useState(0);
  const [report, setReport] = useState<TraceReport>();
  const [error, fail] = useState('');
  const all = global || !path;
  useEffect(() => {
    let live = true;
    fail('');
    setReport(undefined);
    trace(all ? { action: 'review' } : { action: 'inspect', path }).then(r => {
      if (!live) return;
      if (!all && (!hash || !matchesDocument(r, hash))) {
        fail('원문이 변경됐습니다. 문서를 다시 열고 검증을 갱신하세요.');
        return;
      }
      setReport(r);
    }, () => { if (live) fail('TC와 검증 관계를 읽지 못했습니다. 설정을 확인하세요.'); });
    return () => { live = false; };
  }, [path, hash, all, revision]);
  const rows = useMemo(() => report ? rowsFor(report, path ?? '', all) : [], [report, path, all]);
  const suites = new Map<string, string>();
  for (const row of rows) {
    const tc = row.impact ?? row.candidate;
    if (tc) suites.set(tc.scope, tc.label);
  }
  const visible = rows.filter(row => {
    const tc = row.impact ?? row.candidate;
    return (!suite || tc?.scope === suite) &&
      [row.path, row.passage?.quote, row.impact?.quote, tc?.id, tc?.label]
        .some(s => s?.toLowerCase().includes(query.trim().toLowerCase()));
  });
  const count = (match: (r: Row) => boolean) => visible.filter(match).length;
  const changeScope = (value: boolean) => {
    setGlobal(value);
    setSuite('');
    search('');
  };
  return <section className="sr-matrix" aria-label="TC 검증">
    <div className="sr-matrix-tools">
      <button aria-pressed={!all} disabled={!path} onClick={() => changeScope(false)}>현재 문서</button>
      <button aria-pressed={all} onClick={() => changeScope(true)}>전체 재검토</button>
      <button onClick={() => refresh(n => n + 1)}>새로고침</button>
      <select aria-label="Suite 필터" value={suite} onChange={e => setSuite(e.target.value)}>
        <option value="">모든 Suite</option>
        {[...suites].map(([scope,label]) => <option key={scope} value={scope}>{label}</option>)}
      </select>
      <input type="search" aria-label="검증 목록 검색" placeholder="구절, 문서, TC 검색" value={query} onChange={e => search(e.target.value)}/>
    </div>
    {error && <p role="alert">{error}</p>}
    {!report && !error && <p role="status">검증 관계 확인 중</p>}
    {report && <>
      <p className="sr-matrix-count">
        {all ? '전체 문서' : path} · {visible.length}/{rows.length}건
        {!all && ' · 확정 ' + count(r => !!r.impact && !r.impact.reasons.length)}
        {' · 재검토 ' + count(r => !!r.impact?.reasons.length)}
        {!all && ' · 후보 ' + count(r => !!r.candidate) + ' · 공백 ' + count(r => !!r.gap)}
      </p>
      {report.warnings.map((w,i) => <p key={i} role="alert">{w}</p>)}
      <div className="sr-matrix-scroll">
        <table>
          <thead><tr><th>요구 구절</th><th>Suite / TC</th><th>검증 관계</th></tr></thead>
          <tbody>{visible.map(row => {
            const { impact, candidate, passage } = row;
            const tc = impact ?? candidate;
            const target = passage && { path: row.path, quote: passage.quote, anchor: passage.anchor };
            const previous = impact && impact.raw !== passage?.raw;
            const version = report.cases.find(c => c.scope === tc?.scope && c.id === tc?.id)?.version;
            return <tr key={impact?.uid ?? JSON.stringify([row.path, passage?.line, tc?.scope, tc?.id])}>
              <td>
                <small>{row.path} · {passage?.line ?? impact?.line}행</small>
                {previous && <p>이전 · {impact.raw}</p>}
                {passage && <p>{previous ? '현재 같은 위치 · ' : ''}{passage.quote}</p>}
                {target && <button onClick={() => open(target)}>원문</button>}
                {target && <button onClick={() => inspect(target)}>TC 추적</button>}
              </td>
              <td>{tc && (impact && !impact.available ? tc.label + ' · ' + tc.id : caseLink(tc))}
                {impact && version && version !== impact.version && <small>정의 {impact.version} → {version}</small>}
                {row.gap && '유효한 연결 없음'}
              </td>
              <td>{impact ? (impact.reasons.length ? '재검토' : '확정') : candidate ? '후보' : '공백'}
                {impact?.reasons.map(reason => <small key={reason}>{reason}</small>)}
                {candidate && <small>공통 ID · 확인 필요</small>}
              </td>
            </tr>;
          })}</tbody>
        </table>
        {!visible.length && <p>표시할 항목이 없습니다.</p>}
      </div>
    </>}
  </section>;
}
