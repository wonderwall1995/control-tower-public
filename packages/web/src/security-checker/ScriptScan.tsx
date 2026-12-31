import { useEffect, useState } from 'react';
import type { ScanSummary } from '@control-tower/shared/script-scan.ts';
import { ScriptScope } from './ScriptScope';
import { call } from '../git-tracker/api';

const states = { running: '검사 중', done: '완료', partial: '부분 완료', cancelled: '중단', failed: '실패' };
export function ScriptScan({ account, repo, disabled }: { account: string; repo: string; disabled: boolean }) {
  const [run, setRun] = useState<ScanSummary | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [waiting, setWaiting] = useState(false);
  const running = run?.state === 'running';
  const request = (action: string, scope?: object) => call<ScanSummary | null>('POST', '/api/security-checker/script-' + action,
    { account, repo, ...scope, ...(action === 'stop' ? { run: run?.id } : {}) });
  useEffect(() => {
    if (!repo || waiting) return;
    let live = true;
    let timer: number;
    const poll = async () => {
      try {
        const next = await request('status');
        if (!live) return;
        setRun(next);
        setNow(Date.now());
        setError('');
        if (next?.state === 'running') timer = window.setTimeout(poll, 1500);
      } catch (e) {
        if (live) {
          setError((e as Error).message);
          timer = window.setTimeout(poll, 10000);
        }
      }
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [repo, account, running, waiting]);
  async function act(action: string, scope?: object) {
    setOpen(false);
    setWaiting(true);
    try { setRun(await request(action, scope)); setError(''); }
    catch (e) { setError((e as Error).message); }
    finally { setWaiting(false); }
  }
  return <div className="sc-script" data-ui-id="security-checker.left.script" data-ui-info="선택한 브랜치의 전체 스크립트 검사">
    <button className="scan" disabled={!repo || disabled || waiting || running} onClick={() => setOpen(true)}>Script 활용 전체 스캔</button>
    {open && <ScriptScope account={account} repo={repo} close={() => setOpen(false)} start={scope => void act('start', scope)}/>}
    {run && <div role="status">
      <small>{states[run.state]} · {run.branch} · {run.head.slice(0, 9)}</small>
      {running && <><progress aria-label="검사 진행 중"/>
        <small>경과 {Math.max(0, Math.floor((now - Date.parse(run.time)) / 1000))}초</small></>}
      <small>파일 {run.total} · 검사 {run.checked} · 제외 {run.excluded} · 발견 {run.found}</small>
      {run.steps.map(step => <small key={step.tool}>{step.tool} · {step.detail ?? states[step.state === 'unsupported' ? 'partial' : step.state]}</small>)}
      {running && <button disabled={waiting} onClick={() => void act('stop')}>검사 중단</button>}
    </div>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
