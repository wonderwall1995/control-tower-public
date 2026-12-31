import { useEffect, useState } from 'react';
import { FindingIssue } from './FindingIssue';
import { treatments, type Finding, type Treatment } from '@control-tower/shared/script-scan.ts';
import type { ScanSummary, ScriptRun } from '@control-tower/shared/script-scan.ts';
import { call } from '../git-tracker/api';

const stepStates = { running: '실행 중', done: '완료', failed: '실패', unsupported: '미실행' };
const states = { running: '검사 중', done: '완료', partial: '부분 완료', cancelled: '중단', failed: '실패' };
type Target = { account: string; repo: string };
function Action({ account, repo, item, run, index }: Target & { item: Finding; run: string; index: number }) {
  const [record, setRecord] = useState(item.treatment);
  const [state, setState] = useState(record?.state ?? '신규');
  const [note, setNote] = useState(record?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setBusy(true);
    setError('');
    try {
      setRecord(await call<Treatment>('POST', '/api/security-checker/script-treat', { account, repo, run, index, state, note }));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <details><summary>조치 · {record?.state ?? '신규'}</summary>
    {record && <small>{record.note} · {new Date(record.time).toLocaleString('ko-KR')}</small>}
    <label>상태<select value={state} onChange={e => setState(e.target.value)}>
      {treatments.map(value => <option key={value}>{value}</option>)}
    </select></label>
    <input aria-label="조치 근거" placeholder="판단 근거와 재검증 내용" maxLength={1000} value={note} onChange={e => setNote(e.target.value)}/>
    <button disabled={busy || !note.trim()} onClick={() => void save()}>조치 저장</button>
    {error && <small role="alert">{error}</small>}
    <FindingIssue account={account} repo={repo} source={{ script: run, index }} disabled={busy}/>
  </details>;
}

function Detail({ account, repo, id }: Target & { id: string }) {
  const [data, setData] = useState<ScriptRun>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    call<ScriptRun>('POST', '/api/security-checker/script-detail', { account, repo, run: id })
      .then(result => { if (live) setData(result); })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [account, repo, id]);
  if (!data) return <p>{error || '기록 조회 중…'}</p>;
  const checked = data.files.filter(f => f.checked.length);
  const skipped = data.files.filter(f => !f.checked.length);
  return <div className="block">
    <small>{data.repo} · {data.source} · {data.branch} · {data.head}</small>
    {data.excludedFolders && <small>제외 설정 · {data.excludedFolders.join(', ') || '없음'}</small>}
    <small>실행 ID {data.id} · {data.ended ? new Date(data.ended).toLocaleString('ko-KR') : '종료 기록 없음'}</small>
    <details open><summary>발견 항목 {data.findings.length}건</summary>
      {data.findings.map((item, index) => <div key={index} className="sc-answer">
        <strong>{item.comparison} · {item.rule} · {item.severity || '등급 미제공'}</strong>
        <small>{item.tool} · {item.file}{item.line ? ':' + item.line : ''}</small>
        <small>{[item.cve, item.package, item.installed, item.range && '영향 ' + item.range, item.fix && '수정 ' + item.fix, item.evidence].filter(Boolean).join(' · ')}</small>
        <small>{item.tool === 'Gitleaks' ? '해당 위치의 인증정보 노출 여부를 확인하고 실제 값이면 폐기·교체 후 재검사하세요.'
          : item.package ? '영향 버전과 수정 버전을 확인하고 잠금 파일 갱신 후 재검사하세요.'
          : '해당 규칙과 코드 위치를 확인하고 수정 후 같은 도구로 재검사하세요.'}</small>
        {['done', 'partial'].includes(data.state) && <Action account={account} repo={repo} item={item} run={id} index={index}/>}
      </div>)}
    </details>
    {data.previous && <details><summary>직전 {data.previous.slice(0, 9)}에서만 발견 {data.missing?.length ?? 0}건</summary>
      {data.missing?.map((item, index) => <small key={index}>{item.comparison} · {item.rule} · {item.file} {item.line}</small>)}
    </details>}
    <details><summary>검사 파일 {checked.length}개</summary>
      {checked.map(f => <small key={f.path}>{f.path} · {f.checked.join(', ')}</small>)}
    </details>
    <details><summary>제외·미검사 파일 {skipped.length}개</summary>
      {skipped.map(f => <small key={f.path}>{f.path} · {f.excluded || '검사 완료 기록 없음'}</small>)}
    </details>
    <details><summary>실행 기록</summary>
      {data.steps.map(s => <small key={s.tool}>{s.tool} · {s.version} · {stepStates[s.state]} · {s.detail}</small>)}
      {data.feeds?.map(f => <small key={f.name}>{f.name} · {f.count}건 · {f.updated || '수신 실패'} {f.stale && '갱신 실패'}</small>)}
    </details>
  </div>;
}

export function ScriptHistory({ account, repo }: Target) {
  const [runs, setRuns] = useState<ScanSummary[]>([]);
  const [id, setId] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!repo) return;
    let live = true;
    let timer: number;
    const refresh = async () => {
      try {
        const rows = await call<ScanSummary[]>('POST', '/api/security-checker/script-history', { account, repo });
        if (!live) return;
        setRuns(rows);
        setError('');
        timer = window.setTimeout(refresh, rows.some(row => row.state === 'running') ? 2000 : 10000);
      } catch (e) {
        if (live) {
          setError((e as Error).message);
          timer = window.setTimeout(refresh, 10000);
        }
      }
    };
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [account, repo]);
  return <>
    <h3>Script 전체 스캔 · {runs.length}건</h3>
    {error && <p role="alert">{error}</p>}
    <table className="sc-history">
      <thead><tr><th>실행 시각</th><th>커밋</th><th>검사 파일</th><th>발견</th><th>상태</th></tr></thead>
      <tbody>{runs.map(r => <tr key={r.id}>
        <td><button disabled={r.state === 'running'} aria-expanded={id === r.id} onClick={() => setId(id === r.id ? '' : r.id)}>
          {new Date(r.time).toLocaleString('ko-KR')}</button></td>
        <td>{r.branch} · {r.head.slice(0, 9)}</td><td>{r.checked}/{r.total}</td><td>{r.found}</td><td>{states[r.state]}</td>
      </tr>)}</tbody>
    </table>
    {id && <Detail key={id} account={account} repo={repo} id={id}/>}
  </>;
}
