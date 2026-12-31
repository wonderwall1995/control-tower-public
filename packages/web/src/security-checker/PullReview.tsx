import { Requirements, type Settings } from './Requirements';
import { AiReviewPanel } from './AiReviewPanel';
import { useEffect, useState } from 'react';
import { productKind } from '@control-tower/shared/product-areas.ts';
import type { PullChoice, PullScope, ReviewHistory, ReviewRun, Verdict } from '@control-tower/shared/security-checker.ts';
import { branchPull } from '../branchPull';

type Target = { account: string; repo: string };
const stamp = (value: string) => new Date(value).toLocaleString('ko-KR');

async function request<T>(action: string, data: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/security-checker/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '조회 실패');
  return result;
}

export function PullPicker({ account, repo, number, onChange, refresh, disabled }: Target & { number: number; onChange: (n: number) => void; refresh: () => void; disabled: boolean }) {
  const [choices, setChoices] = useState<PullChoice[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    request<PullChoice[]>('pulls', { account, repo }, controller.signal)
      .then(rows => {
        if (controller.signal.aborted) return;
        setChoices(rows);
        if (number && !rows.some(row => row.number === number)) onChange(0);
      }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [account, repo, retry]);
  return <>
    <label>PR 선택 · 최근 100건
      <select disabled={disabled || !choices} value={number} onChange={event => onChange(Number(event.target.value))}>
        <option value={0}>저장소 전체</option>
        {choices?.map(p => <option key={p.number} value={p.number}>#{p.number} · {p.state} · {p.title}</option>)}
      </select>
    </label>
    {error && <small role="alert">{error}</small>}
    {choices?.length === 0 && <small>등록된 PR 없음</small>}
    <div className="sc-actions">
      <button disabled={disabled || (!choices && !error)} onClick={() => {
        setError(''); setRetry(n => n + 1);
      }}>{!choices && !error ? 'PR 조회 중…' : 'PR 갱신'}</button>
      <button disabled={disabled} onClick={refresh}>보안 현황 갱신</button>
    </div>
  </>;
}

export function ScopeNote({ scope }: { scope?: PullScope }) {
  if (!scope) return null;
  return scope.after !== null ? <small>PR #{scope.after} 위에 쌓인 PR입니다. #{scope.after}까지의 변경은 빼고 이 PR의 변경만 봅니다.</small>
    : scope.known ? null : <small role="alert">앞선 PR에 쌓인 PR인지 확인하지 못했습니다. 다른 PR의 변경이 섞였을 수 있습니다.</small>;
}

function RunEvidence({ run }: { run: ReviewRun }) {
  const url = 'https://github.com/' + run.repo;
  return <>
    <div className="block">
      <strong>GitHub 검사 · {run.checks.length || (run.checksComplete ? 0 : '—')}</strong>
      {!run.checksComplete && <small>미확인 · 조회 권한 또는 일부 결과 누락</small>}
      {!run.checks.length && run.checksComplete && <small>이 커밋에 연결된 검사 없음</small>}
      {run.checks.map(check => <a className="sc-link" key={check.id} target="_blank" rel="noreferrer"
        href={url + '/runs/' + check.id}>{check.name} · {check.outcome} ↗</a>)}
    </div>
    <div className="block">
      {run.areas && (run.filesComplete || Object.keys(run.areas).length > 0) && <>
        <strong>변경 경로 · 삭제 포함{!run.filesComplete && ' · 일부'}</strong>
        <small>서버 {run.areas.server ?? 0} · 웹 {run.areas.web ?? 0} · 공통 {run.areas.shared ?? 0} · 기타 {run.areas.other ?? 0}</small>
        <small>변경 대상 · {productKind(run.areas)} · 폴더 이름으로 추정</small>
      </>}
      {!run.filesComplete && <small>변경 파일 일부 또는 전체 미확인</small>}
      {(['documents', 'tests'] as const).map(key => <details key={key}>
        <summary>{key === 'documents' ? '문서' : '테스트'} 변경 · {run[key].length || (run.filesComplete ? 0 : '—')}</summary>
        {run[key].map(file => <a className="sc-link" key={file} target="_blank" rel="noreferrer"
          href={url + '/blob/' + run.head + '/' + file.split('/').map(encodeURIComponent).join('/')}>{file} ↗</a>)}
      </details>)}
      <small>파일명 기준 · 삭제 제외</small>
    </div>
  </>;
}

export function PullReview({ account, repo, number, settings, onHistory, data, scanning }: Target & { number: number; settings: Settings; onHistory: (data: ReviewHistory) => void; data?: ReviewHistory; scanning: boolean }) {

  const [error, setError] = useState('');
  const [busy, setBusy] = useState('history');
  const [verdict, setVerdict] = useState<Verdict>('미확인');
  const [note, setNote] = useState('');
  const [selected, setSelected] = useState('');

  const run = data?.runs.find(r => r.id === selected) ?? data?.runs[0];
  const current = run && data && run.head === data.head && run.base === data.base && run.id === data.runs[0]?.id;
  const decisions = data?.decisions.filter(d => d.run === run?.id) ?? [];

  useEffect(() => {
    const controller = new AbortController();
    // Choosing a pull request chooses its branch (DEC-0081).
    branchPull(repo, 'PR #' + number, () => request<ReviewHistory>('history', { account, repo, number }, controller.signal), result => result.head)
      .then(onHistory).catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(''); });
    return () => controller.abort();
  }, [account, repo, number]);

  async function execute(action: string, more: object = {}) {
    setBusy(action);
    setError('');
    try {
      const extra = action === 'decision' ? { run: run?.id, verdict, note } : action === 'review' ? { bindings: settings.bindings } : more;
      const result = await request<ReviewHistory>(action, { account, repo, number, ...extra });
      onHistory(result);
      setSelected('');
      setNote('');
      setVerdict('미확인');
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(''); }
  }

  return <div className="scroll sc-review" aria-live="polite">
    <div className="block">
      <a className="sc-link" href={'https://github.com/' + repo + '/pull/' + number} target="_blank" rel="noreferrer">{repo} #{number} ↗</a>

      {data && <small>기준 {data.base.slice(0, 9)} → 최신 {data.head.slice(0, 9)}</small>}
      <small>GitHub 검사, 로컬 검사 기록과 변경된 문서·테스트 파일을 확인합니다.</small>

      {error && <p role="alert">요청 실패 · {error}</p>}
    </div>
    <h3>로컬 기록 <button disabled={!!busy || scanning} onClick={() => execute('history')}>이력 갱신</button></h3>
    {busy === 'history' && <p>커밋 확인 중…</p>}
    {data && !run && <p>왼쪽에서 선택 PR 스캔을 시작하세요.</p>}
    {run && data && <>
      <div className="block">
        <select aria-label="검토 이력" disabled={!!busy || scanning} value={run.id} onChange={e => {
          setSelected(e.target.value); setNote(''); setVerdict('미확인');
        }}>
          {data.runs.map(r => <option key={r.id} value={r.id}>{stamp(r.time)} · {r.head.slice(0, 8)}</option>)}
        </select>
        {(!current || error) && <strong>이전 기록 · 현재 판정 미확인</strong>}
        <small>기록 기준 {(run.scope?.start ?? run.base).slice(0, 9)} → {run.head.slice(0, 9)}</small>
        <ScopeNote scope={run.scope}/>
      </div>
      {run.assessment ? <Requirements repo={repo} assessment={run.assessment} baseline={run.baseline}
        previous={data.runs[data.runs.indexOf(run) + 1]?.assessment} jobs={run.checks} settings={settings} disabled={!!busy || scanning}/>
        : <p>이전 형식의 기록입니다. 검사 현황을 확인하려면 재점검하세요.</p>}
      <RunEvidence run={run}/>
      <h3>{current && !error ? 'PR 전체에 대한 사람의 검토' : '이전 검토'} · {decisions[0]?.verdict ?? '미확인'}</h3>
      {decisions.map((d, i) => <div className="block" key={i}>{d.verdict} · {d.note}<small>{stamp(d.time)}</small></div>)}
      {current && !error && <div className="block">
        <label>판정<select disabled={!!busy || scanning} value={verdict} onChange={e => setVerdict(e.target.value as Verdict)}>
          {['충족', '조치 필요', '미확인', '해당 없음'].map(v => <option key={v}>{v}</option>)}
        </select></label>
        <textarea aria-label="판정 근거" disabled={!!busy || scanning} placeholder="판정 근거 또는 추가 확인 질문" value={note} maxLength={1000} onChange={e => setNote(e.target.value)}/>
        <button disabled={!!busy || scanning || !note.trim()} className="scan" onClick={() => execute('decision')}>로컬에 기록</button>
      </div>}
    </>}
    {data && <AiReviewPanel account={account} number={number} repo={repo} data={data} busy={scanning ? 'ai-review' : busy} stale={!!error} run={execute}/>}
  </div>;
}
