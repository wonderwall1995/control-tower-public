import { useEffect, useRef, useState } from 'react';
import { relationLabel, type ReasonLink } from '@control-tower/shared/safe-room/reasons.ts';
import type { TraceReport } from '@control-tower/shared/safe-room/trace.ts';
import { trace, type Picked } from './Trace';

type End = ReasonLink['from'];
type Focus = Picked & { line?: number };
const states = {
  ok: '원문 확인', revised: '버전 변경', changed: '구절 변경', missing: '문서 없음', ambiguous: '중복 구절',
};

function matches(focus: Focus, end: End) {
  if (focus.path !== end.path || focus.anchor !== end.anchor) return false;
  if (focus.line !== undefined && end.line !== undefined)
    return focus.line >= end.line && focus.line <= (end.lastLine ?? end.line) &&
      (focus.quote.includes(end.quote) || end.quote.includes(focus.quote));
  return focus.quote === end.quote;
}

export function Relations({ start, reasons, open, inspect, tc: tcOn }: {
  /** TC verification is shown only when Settings › Safe-room turns it on. */
  tc: boolean;
  start: Picked;
  reasons: ReasonLink[];
  open: (target: Picked) => void;
  inspect: (target: Picked) => void;
}) {
  const title = useRef<HTMLElement>(null);
  const [history, setHistory] = useState<Focus[]>([start]);
  const [direction, setDirection] = useState('both');
  const [selected, select] = useState<string>();
  const [report, setReport] = useState<TraceReport>();
  const [error, fail] = useState(false);
  const focus = history[history.length - 1];
  useEffect(() => { title.current?.focus(); }, [focus]);
  useEffect(() => {
    let live = true;
    setReport(undefined);
    fail(false);
    if (!tcOn) return;
    trace({ action: 'inspect', path: focus.path }).then(r => {
      if (live) setReport(r);
    }, () => { if (live) fail(true); });
    return () => { live = false; };
  }, [focus.path, tcOn]);
  const passages = report?.passages.filter(p => p.anchor === focus.anchor &&
    (focus.line !== undefined ? p.line === focus.line : p.quote.includes(focus.quote))) ?? [];
  const passage = passages.length === 1 ? passages[0] : undefined;
  const center = passage ? { ...focus, quote: passage.quote, line: passage.line } : focus;
  const edges = passages.length > 1 ? [] : reasons.flatMap(link => {
    const from = matches(center, link.from);
    const to = matches(center, link.to);
    if ((!from && !to) || (direction === 'in' && !to) || (direction === 'out' && !from)) return [];
    const reverse = direction === 'in' || !from;
    return [{ link, reverse, target: reverse ? link.from : link.to }];
  });
  const cases = report?.impacts.filter(i => i.path === focus.path && passage &&
    (i.current?.line === passage.line || (!i.current && i.anchor === passage.anchor && i.quote === passage.quote))) ?? [];
  const gap = passage && report?.gaps.some(p => p.line === passage.line);
  const location = (end: End) => end.path + (end.line ? ' · ' + end.line + '행' : '');
  function move(target: Focus) {
    setHistory(old => [...old, target]);
    select(undefined);
    setDirection('both');
  }
  return <section className="sr-relations" aria-label="구절 관계 그래프">
    <nav>
      <button disabled={history.length === 1} onClick={() => {
        setHistory(old => old.slice(0, -1));
        select(undefined);
        setDirection('both');
      }}>← 이전 구절</button>
      <select aria-label="관계 방향" value={direction} onChange={e => setDirection(e.target.value)}>
        <option value="both">양방향</option>
        <option value="out">나가는 관계</option>
        <option value="in">들어오는 관계</option>
      </select>
      <span>{edges.length}개 관계</span>
    </nav>
    <div className="sr-focus">
      <small>{focus.path}{passage && ' · ' + passage.line + '행'}</small>
      <strong ref={title} tabIndex={-1}>{focus.quote}</strong>
      <button disabled={passages.length > 1} onClick={() => open(focus)}>원문 열기</button>
    </div>
    {passages.length > 1 && <div role="alert">같은 문구가 반복됩니다. 위치를 선택하세요.
      {passages.map(p => <button key={p.line} onClick={() => move({ ...focus, line: p.line })}>{p.line}행</button>)}
    </div>}
    {edges.map(({ link, reverse, target }) => {
      const expanded = selected === link.anchor;
      const available = target.state === 'ok' || target.state === 'revised';
      const label = relationLabel(link, reverse);
      return <div className="sr-edge" key={link.anchor}>
        <button className="sr-edge-label" aria-expanded={expanded}
          onClick={() => select(expanded ? undefined : link.anchor)}>
          {reverse ? '← ' : '→ '}{label}{link.cycle && ' · 순환'}
        </button>
        <div className="sr-endpoint">
          <small>{location(target)} · {states[target.state]}</small>
          <button disabled={!available} onClick={() => move(target)}>{target.quote}</button>
          <button disabled={!available} onClick={() => open(target)}>원문 열기</button>
        </div>
        {expanded && <div className="sr-edge-info">
          <strong>{link.reason}</strong>
          <p>{location(link.from)} → {location(link.to)}</p>
          <p>{states[link.from.state]} → {states[link.to.state]}</p>
          <small>{link.date || '기록일 미상'} · {link.relation
            ? '사용자 확인 · ' + (link.relation.origin === 'manual' ? '직접 연결' : '추천에서 연결')
            : '확인 정보 없음'}</small>
          {link.cycle && <p role="alert">대체 순환 · 현행 정책 확인 필요</p>}
        </div>}
      </div>;
    })}
    {tcOn && !report && !error && <p role="status">TC 상태 확인 중</p>}
    {error && <p role="status">TC 상태를 확인할 수 없습니다.</p>}
    {direction !== 'out' && cases.map(tc => <div className="sr-edge" key={tc.uid}>
      <span>← 검증받음</span>
      <div className="sr-endpoint">
        <strong>{tc.label} · {tc.id}</strong>
        <small>{tc.reasons.join(' · ') || '관계 확정'}</small>
        {tc.available && <a target="_blank" rel="noopener" href={'/tc?' + new URLSearchParams({scope: tc.scope, case: tc.id})}>TC 열기 ↗</a>}
      </div>
    </div>)}
    {direction !== 'out' && gap && <div className="sr-edge sr-gap-edge"><span>검증 공백</span>
      <button onClick={() => inspect({ ...focus, quote: passage.quote })}>TC 찾기</button>
    </div>}
    {(report || !tcOn) && !edges.length && passages.length < 2 && (direction === 'out' || (!gap && !cases.length)) && <p>이 방향에 기록된 관계가 없습니다.</p>}
  </section>;
}
