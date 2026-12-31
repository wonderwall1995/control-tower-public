import { useEffect, useState } from 'react';
import { features, runStatuses, type DbStatus, type Run, type RunEvent, type RunPage, type RunStatus } from '@control-tower/shared/runs.ts';
import './logs.css';

// Feature run history (REQ-0023): what each feature did, from common.run with its feature detail; open a run for its events.
const statusNames: Record<RunStatus, string> = { running: '진행 중', succeeded: '성공', failed: '실패', canceled: '취소' };
const level: Record<RunStatus, string> = { running: 'info', succeeded: 'info', failed: 'error', canceled: 'warning' };
const featureName = (key: string) => features.find(f => f.key === key)?.name ?? key;
const duration = (run: Run) => run.finishedAt ? `${((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000).toFixed(1)}초` : '';

function Events({ run }: { run: Run }) {
  const [events, setEvents] = useState<RunEvent[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    fetch(`/api/runs/${run.id}/events`).then(async r => { if (!r.ok) throw new Error(); return (await r.json() as { events: RunEvent[] }).events; })
      .then(list => { if (current) setEvents(list); }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [run.id]);
  return <>
    <dl><dt>기능</dt><dd>{featureName(run.feature)}</dd><dt>종류</dt><dd>{run.kind}</dd><dt>대상</dt><dd>{run.target ?? '-'}</dd>
      <dt>시작</dt><dd>{new Date(run.startedAt).toLocaleString('ko-KR')}</dd><dt>끝</dt><dd>{run.finishedAt ? new Date(run.finishedAt).toLocaleString('ko-KR') : '-'}</dd></dl>
    {Object.keys(run.summary).length > 0 && <pre>{JSON.stringify(run.summary, null, 2)}</pre>}
    {Object.keys(run.detail).length > 0 && <pre>{JSON.stringify(run.detail, null, 2)}</pre>}
    {error ? <p>이벤트를 가져오지 못했습니다.</p> : !events ? <p>이벤트를 가져오는 중…</p> : events.length === 0 ? <p>이벤트 없음</p>
      : <ol className="run-events">{events.map(e => <li key={e.id}><span className={`log-level log-level-${e.level}`}>{e.level}</span> <time dateTime={e.occurredAt}>{new Date(e.occurredAt).toLocaleTimeString('ko-KR')}</time> {e.message}</li>)}</ol>}
  </>;
}

export default function RunViewer() {
  const [feature, setFeature] = useState('');
  const [status, setStatus] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [before, setBefore] = useState('');
  const [db, setDb] = useState<DbStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    setLoading(true); setError(null);
    const params = new URLSearchParams({ limit: '30' });
    for (const [k, v] of Object.entries({ feature, status, before })) if (v) params.set(k, v);
    void Promise.all([
      fetch('/api/db/status', { signal: controller.signal }).then(r => r.json() as Promise<DbStatus>),
      fetch(`/api/runs?${params}`, { signal: controller.signal }).then(async r => {
        if (r.status === 503) return null;
        if (!r.ok) throw new Error();
        return await r.json() as RunPage;
      }),
    ]).then(([state, page]) => {
      if (!current) return;
      setDb(state);
      setRuns(old => page ? (before ? [...old, ...page.runs.filter(r => !old.some(o => o.id === r.id))] : page.runs) : []);
      setNext(page?.nextCursor ?? null);
    }).catch(() => { if (current) setError('실행 기록을 가져오지 못했습니다. API와 DB 상태를 확인하세요.'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; controller.abort(); };
  }, [feature, status, before, revision]);
  const filter = (set: (v: string) => void, value: string) => { set(value); setBefore(''); setRuns([]); };
  return <section className="log-viewer" aria-label="기능 실행 기록" data-ui-id="runs.viewer" data-ui-info="기능별 실행(run)·이벤트 기록 조회">
    <p className="log-intro" data-ui-id="runs.db" data-ui-info="DB 연결 상태">{db ? `${db.connected ? 'PostgreSQL 연결됨' : 'DB 없음'} · 로그 저장소 ${db.logStore === 'postgres' ? 'PostgreSQL' : '파일'} — ${db.message}` : 'DB 상태 확인 중…'}</p>
    <form className="log-filters" onSubmit={event => event.preventDefault()} data-ui-id="runs.filters" data-ui-info="기능·상태 필터">
      <label>기능<select value={feature} onChange={e => filter(setFeature, e.target.value)}><option value="">전체 기능</option>{features.map(f => <option key={f.key} value={f.key}>{f.name}</option>)}</select></label>
      <label>상태<select value={status} onChange={e => filter(setStatus, e.target.value)}><option value="">전체 상태</option>{runStatuses.map(s => <option key={s} value={s}>{statusNames[s]}</option>)}</select></label>
      <button type="button" disabled={loading} onClick={() => { setBefore(''); setRevision(v => v + 1); }}>새로고침</button>
    </form>
    <div role="status" aria-live="polite">{error ?? (loading ? '실행 기록을 가져오는 중…' : `${runs.length}건 표시`)}</div>
    {!loading && !error && runs.length === 0 && <p className="log-empty">{db && !db.connected ? 'DB가 연결되지 않아 실행 기록이 꺼져 있습니다(pnpm db:up 후 서버 재시작).' : '조건에 맞는 실행 기록이 없습니다.'}</p>}
    <ol className="log-list" aria-busy={loading} data-ui-id="runs.list" data-ui-info="최신순 실행 목록, 펼치면 이벤트">
      {runs.map(run => <li key={run.id}>
        <details><summary><span className={`log-level log-level-${level[run.status]}`}>{statusNames[run.status]}</span><time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString('ko-KR')}</time><span className="log-project">{featureName(run.feature)}</span><span>{run.title}</span><span className="run-duration">{duration(run)}</span></summary>
          <Events run={run}/>
        </details>
      </li>)}
    </ol>
    {next && <button type="button" disabled={loading} onClick={() => setBefore(next)} data-ui-id="runs.more" data-ui-info="이전 실행 더 보기">이전 실행 더 보기</button>}
  </section>;
}
