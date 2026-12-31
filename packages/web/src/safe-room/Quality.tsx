import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import type { ReasonLink } from '@control-tower/shared/safe-room/reasons.ts';
import type { TraceReport } from '@control-tower/shared/safe-room/trace.ts';
import { matchesDocument, trace, type Picked } from './Trace';

type Props = {
  path: string;
  hash: string;
  reader: RefObject<HTMLElement | null>;
  reasons: ReasonLink[];
  open: (pick: Picked) => void;
};

export function Quality({ path, hash, reader, reasons, open }: Props) {
  const [report, setReport] = useState<TraceReport>();
  const [error, setError] = useState('');
  const [offsets, setOffsets] = useState(new Map<number, number>());
  const [refresh, reload] = useState(0);
  useEffect(() => {
    let active = true;
    setReport(undefined);
    setError('');
    trace({ action: 'inspect', path }).then(result => {
      if (!active) return;
      if (matchesDocument(result, hash)) setReport(result);
      else setError('원문이 변경됐습니다. 문서를 다시 열어 주세요.');
    }, () => { if (active) setError('TC 상태를 읽지 못했습니다. 설정을 확인하세요.'); });
    return () => { active = false; };
  }, [path, hash, refresh]);

  useLayoutEffect(() => {
    const root = reader.current;
    if (!root || !report) return;
    const measure = () => {
      const positions = new Map<number, number>();
      const counts = new Map<string, number>();
      for (const p of report.passages) counts.set(p.quote, (counts.get(p.quote) ?? 0) + 1);
      const nodes = Array.from(root.querySelectorAll('p,li,tr,h1,h2,h3,h4,h5,h6'));
      const normalize = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
      const index = new Map<string, Element[]>();
      for (const node of nodes) {
        const text = normalize(node.textContent ?? '');
        index.set(text, [...(index.get(text) ?? []), node]);
      }
      for (const p of report.passages) {
        const matches = index.get(normalize(p.quote));
        if (matches?.length === 1 && counts.get(p.quote) === 1) {
          positions.set(p.line, matches[0].getBoundingClientRect().top - root.getBoundingClientRect().top);
        }
      }
      setOffsets(positions);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    root.addEventListener('scroll', measure);
    measure();
    return () => { observer.disconnect(); root.removeEventListener('scroll', measure); };
  }, [reader, report]);

  const rows = report?.passages.flatMap(p => {
    const links = report.impacts.filter(i => i.path === path && i.current?.line === p.line);
    const conflicts = reasons.filter(r => r.relation?.kind === 'conflicts' &&
      [r.from, r.to].some(end => end.path === path && end.line !== undefined &&
        end.line >= p.line && end.line < p.line + p.raw.split('\n').length));
    const labels = [
      links.some(i => !i.reasons.length) && '확정',
      links.some(i => i.reasons.length) && '재검토',
      report.gaps.some(g => g.line === p.line) && '공백',
      conflicts.length > 0 && '충돌',
    ].filter(Boolean);
    if (!labels.length) return [];
    const evidence = [...links.map(i => i.label + ' / ' + i.id + ' · ' + (i.reasons.join(' · ') || '검증 관계 확정')),
      ...conflicts.map(r => r.reason + ' · ' + (r.from.path === path ? r.to.path : r.from.path))];
    return [{ p, label: labels.join(' · '), evidence }];
  }) ?? [];
  const inline = rows.filter(r => offsets.has(r.p.line));
  const other = rows.filter(r => !offsets.has(r.p.line));
  const button = ({ p, label, evidence }: typeof rows[number]) =>
    <button key={p.line} type="button" onClick={() => open({ path, anchor: p.anchor, quote: p.quote })}
      title={[p.quote, ...evidence].join('\n')} aria-label={p.line + '행 ' + label + ' ' + evidence.join(' ')}>
      {p.line}행 · {label}
    </button>;
  return <div className="sr-quality">
    <div className="sr-quality-head">
    <button type="button" onClick={() => reload(n => n + 1)}>상태 갱신</button>
    {error && <p role="alert">{error}</p>}
    {report && <details>
      <summary>검증 관계 {rows.length}건 · 실행 결과 별도</summary>
      {rows.map(r => <div key={r.p.line}>{button(r)}<p>{r.p.quote}</p>
        {r.evidence.map((s,i) => <small key={i}>{s}</small>)}</div>)}
      {report.warnings.map((w,i) => <p key={i}>{w}</p>)}
    </details>}
    {other.length > 0 && <small>위치가 모호한 {other.length}건은 목록에서 확인하세요.</small>}
    </div>
    <div className="sr-quality-rail">
      {inline.map(r => <div key={r.p.line} style={{ top: offsets.get(r.p.line) }}>{button(r)}</div>)}
    </div>
  </div>;
}
