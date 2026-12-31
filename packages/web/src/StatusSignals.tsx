import { useEffect, useState } from 'react';
import type { useProjectConnection } from './useProjectConnection';
import SidebarPanel from './SidebarPanel';
import LogViewer from './LogViewer';
import RunViewer from './RunViewer';
import type { LogPage, LogSourceStatus } from '@control-tower/shared/logs.ts';

type Connection = ReturnType<typeof useProjectConnection>;
export type Signal = 'hook' | 'api' | 'logs' | 'runs';
export const SIGNAL_TITLE: Record<Signal, string> = { hook: 'Hook Status', api: 'API Status', logs: 'Project Logs', runs: 'Feature Runs' };
const apiStateOf = (connection: Connection) => connection.loading ? '확인 중' : connection.error ? '응답 실패' : connection.data ? '응답 수신' : '미확인';

/** A signal's detail, shown inside page.overview. */
export function SignalDetail({ signal, connection }: { signal: Signal; connection: Connection }) {
  if (signal === 'runs') return <RunViewer/>;
  if (signal !== 'api') return <LogViewer key={signal} initialKind={signal === 'hook' ? 'hook' : undefined}/>;
  return <>
    <p>프로젝트 조회 API: {apiStateOf(connection)}</p>
    {connection.data && <p>마지막 수집: {new Date(connection.data.collectedAt).toLocaleString('ko-KR')}</p>}
    <p>{connection.error ?? '현재 화면에서 받은 /api/projects 응답을 표시합니다. 개별 프로젝트나 실행 시스템 전체의 정상 여부를 뜻하지 않습니다.'}</p>
  </>;
}

export default function StatusSignals({ connection, onOpen: open }: { connection: Connection; onOpen: (signal: Signal) => void }) {
  const [hook, setHook] = useState({ count: 0, state: 'waiting' });
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    async function load() {
      try {
        const responses = await Promise.all(['/api/logs?kind=hook&limit=1', '/api/logs/sources'].map(url => fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })));
        if (responses.some(response => !response.ok)) throw new Error();
        const logs = await responses[0].json() as LogPage;
        const status = await responses[1].json() as { sources: LogSourceStatus[] };
        if (current) setHook({ count: logs.hooks, state: status.sources.find(source => source.id === 'github.webhook')?.state ?? 'unconfigured' });
      } catch { if (current) setHook(old => ({ ...old, state: 'error' })); }
    }
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => { current = false; controller.abort(); window.clearInterval(timer); };
  }, []);
  const apiState = apiStateOf(connection);
  const apiTone = connection.loading ? 'pending' : connection.error ? 'error' : connection.data ? 'received' : 'unknown';
  return <><SidebarPanel id="sidebar.status-group" title="Status">
    <button type="button" className="sidebar-button status-button" onClick={() => open('hook')} data-ui-id="sidebar.status.hook" data-ui-info="저장된 훅 로그 및 수집원 상태 조회">
      <span className={`signal-dot ${hook.state === 'error' ? 'error' : hook.state === 'received' ? 'received' : 'unknown'}`} aria-hidden="true"/><span>Hook Status</span><span className="signal-label">{hook.state === 'error' ? '수집 오류' : hook.count ? `${hook.count}건` : hook.state === 'received' ? '저장 0건' : hook.state === 'waiting' ? '확인 중' : '미설정'}</span>
    </button>
    <button type="button" className="sidebar-button status-button" onClick={() => open('api')} data-ui-id="sidebar.status.api" data-ui-info="기존 프로젝트 조회 API의 응답 신호 확인">
      <span className={`signal-dot ${apiTone}`} aria-hidden="true"/><span>API Status</span><span className="signal-label">{apiState}</span>
    </button>
  </SidebarPanel>
  <SidebarPanel id="sidebar.logs-group" title="Logs">
    <button type="button" className="sidebar-button status-button" onClick={() => open('logs')} data-ui-id="sidebar.logs.all" data-ui-info="프로젝트 전체 훅·작업·시스템 로그를 page.overview에 표시">Project Logs</button>
  </SidebarPanel>
  <SidebarPanel id="sidebar.runs-group" title="Runs">
    <button type="button" className="sidebar-button status-button" onClick={() => open('runs')} data-ui-id="sidebar.runs.all" data-ui-info="기능별 실행(run)·이벤트 기록을 page.overview에 표시(REQ-0023)">Feature Runs</button>
  </SidebarPanel>
  </>;
}
