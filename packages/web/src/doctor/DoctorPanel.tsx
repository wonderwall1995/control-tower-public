import { useEffect, useRef, useState } from 'react';
import type { DoctorItem, DoctorReport, DoctorState } from '@control-tower/shared/doctor.ts';
import { openSettings, type SettingsTab } from '../settings/SettingsPanel';
import './terminal.css';

const states: Record<DoctorState, string> = {
  ok: 'OK', warn: 'WARN', fail: 'FAIL', unset: 'UNSET', unknown: 'UNKNOWN',
};
const groups = ['system', 'feature'] as const;
const stamp = (time: string) => new Date(time).toLocaleTimeString('ko-KR', { hour12: false });

async function diagnose(signal: AbortSignal, update: (items: DoctorItem[], total: number) => void) {
  const response = await fetch('/api/doctor', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    headers: { Accept: 'application/x-ndjson' },
  });
  if (!response.ok) throw Error('HTTP ' + response.status);
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) {
    const report: DoctorReport = await response.json();
    update(report.items, report.items.length);
    return report.checkedAt;
  }
  if (!response.body) throw Error('응답 본문이 없습니다.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '', total = 0, checkedAt = '';
  const items: DoctorItem[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const lines = (buffer + value).split('\n');
    buffer = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.total !== undefined) total = event.total;
      if (event.item) items[event.index] = event.item;
      if (event.checkedAt) checkedAt = event.checkedAt;
    }
    update(items.filter(Boolean), total);
  }
  if (buffer || !checkedAt || items.filter(Boolean).length !== total) throw Error('진단 응답이 중간에 끊겼습니다.');
  return checkedAt;
}

function Result({ item, expanded, toggle }: { item: DoctorItem; expanded: boolean; toggle: () => void }) {
  return <li data-state={item.state} data-ui-id={`doctor.item.${item.id}`} data-ui-info={item.label}>
    <div className="dt-line">
      <button type="button" className="dt-item" aria-expanded={expanded} onClick={toggle}>
        <span className="dt-mark">{expanded ? '−' : '+'}</span>
        <span className="dt-state">{states[item.state]}</span>
        <strong>{item.label}</strong>
        <span className="dt-detail">{item.detail}</span>
      </button>
      {item.settings && item.state !== 'ok' &&
        <button className="dt-settings" type="button" onClick={() => openSettings(item.settings as SettingsTab)}
          data-ui-id={`doctor.item.${item.id}.settings`} data-ui-info="이 항목의 Settings 탭으로">설정으로 ↗</button>}
    </div>
    {expanded && <dl>
      <dt>id</dt><dd>{item.id}</dd>
      <dt>scope</dt><dd>{item.range}</dd>
      {item.affects.length > 0 && <><dt>affects</dt><dd>{item.affects.join(', ')}</dd></>}
      {item.fix && <><dt>fix</dt><dd>{item.fix}</dd></>}
      <dt>checked</dt><dd>{stamp(item.checkedAt)}</dd>
    </dl>}
  </li>;
}

export default function DoctorPanel({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<DoctorItem[]>([]);
  const [total, setTotal] = useState(0);
  const [checkedAt, setCheckedAt] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [command, setCommand] = useState('');
  const [message, setMessage] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]);
  const output = useRef<HTMLDivElement>(null);
  const current = useRef<AbortController | null>(null);

  function check() {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError('');
    setMessage('');
    setItems([]);
    setTotal(0);
    setCheckedAt('');
    setExpanded([]);
    if (output.current) output.current.scrollTop = 0;
    void diagnose(controller.signal, (next, count) => {
      if (!controller.signal.aborted) { setItems(next); setTotal(count); }
    }).then(time => {
      if (!controller.signal.aborted) setCheckedAt(time);
    }).catch(err => {
      if (!controller.signal.aborted) setError('진단 실패 · ' + (err as Error).message);
    }).finally(() => {
      if (current.current === controller) { current.current = null; setBusy(false); }
    });
  }
  useEffect(() => {
    // Let the terminal mount first. StrictMode's discarded effect never starts a request.
    const frame = requestAnimationFrame(check);
    return () => {
      cancelAnimationFrame(frame);
      current.current?.abort();
      current.current = null;
    };
  }, []);

  function submit(text: string) {
    const [verb, id] = text.trim().split(/\s+/);
    setCommand('');
    setMessage('');
    if (verb === 'doctor') check();
    else if (verb === 'help') setMessage('doctor  다시 진단    show <id>  상세 정보    exit  닫기');
    else if (verb === 'exit') onClose();
    else if (verb === 'show') {
      const item = items.find(i => i.id === id);
      if (!item) { setMessage('항목 ID를 확인하세요. 예시  show system.git'); return; }
      setExpanded([item.id]);
      requestAnimationFrame(() => output.current?.querySelector(`[data-ui-id="doctor.item.${item.id}"]`)?.scrollIntoView({ block: 'nearest' }));
    } else if (verb) setMessage('지원하지 않는 명령입니다. help로 명령을 확인하세요.');
  }

  return <section className="doctor-terminal" aria-label="Doctor" data-ui-id="doctor" data-ui-info="읽기 전용 진단 터미널">
    <header>
      <h2><span aria-hidden="true">›_</span> Doctor</h2>
      <span className="dt-mode">READ ONLY</span>
      <button className="dt-close" type="button" onClick={onClose} aria-label="닫기" data-ui-id="page.overview.close">×</button>
    </header>
    <div className="dt-output" ref={output}>
      <div className="dt-status">
        <span><b>$</b> doctor</span>
        <span role="status">{busy ? '진단 중' : error ? '중단' : '완료'} · {items.length}/{total || '–'}</span>
        <button type="button" onClick={check} disabled={busy} data-ui-id="doctor.again" data-ui-info="전체 다시 진단">↻ 다시 진단</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {groups.map(scope => {
        const group = items.filter(i => i.scope === scope);
        return group.length > 0 && <section key={scope} data-ui-id={`doctor.${scope}`} data-ui-info={scope}>
          <h3>{scope} <span>{group.length}</span></h3>
          <ul>{group.map(item => <Result key={item.id} item={item} expanded={expanded.includes(item.id)}
            toggle={() => setExpanded(ids => ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])} />)}</ul>
        </section>;
      })}
      {checkedAt && <div className="dt-summary">
        <span>{stamp(checkedAt)}</span>
        {(Object.keys(states) as DoctorState[]).map(state => {
          const count = items.filter(i => i.state === state).length;
          return count > 0 && <span key={state} data-state={state}>{states[state]} {count}</span>;
        })}
      </div>}
    </div>
    <form onSubmit={e => { e.preventDefault(); submit(command); }}>
      {message && <div className="dt-message" role="status">{message}</div>}
      <div className="dt-input"><b aria-hidden="true">$</b>
        <input aria-label="Doctor 명령" autoComplete="off" spellCheck={false} placeholder="help"
          value={command} onChange={e => setCommand(e.target.value)} />
        <button type="submit">Enter ↵</button>
      </div>
    </form>
  </section>;
}
