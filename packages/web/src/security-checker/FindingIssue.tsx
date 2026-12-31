import { useState } from 'react';
import type { IssuePreview, IssueResult, IssueSource } from '@control-tower/shared/security-checker.ts';
import type { ProjectSummary } from '@control-tower/shared/git-tracker.ts';
import { call } from '../git-tracker/api';

type Catalog = { account: string; projects: ProjectSummary[]; errors: string[] };
type Props = { account: string; repo: string; source: IssueSource; disabled: boolean };

export function FindingIssue({ account, repo, source, disabled }: Props) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [project, setProject] = useState('');
  const [preview, setPreview] = useState<IssuePreview>();
  const [result, setResult] = useState<IssueResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = disabled || busy;
  const link = (n: number) => <a className="sc-link" href={`https://github.com/${repo}/issues/${n}`} target="_blank" rel="noreferrer">{repo}#{n} ↗</a>;
  async function run(action: 'projects' | 'issue-preview' | 'issue') {
    setBusy(true);
    setError('');
    try {
      if (action === 'projects') {
        const data = await call<Catalog>('POST', '/api/git-tracker/projects');
        if (data.account !== account) throw new Error('SC와 GT에서 같은 Common 계정을 선택하세요.');
        setCatalog(data);
      } else {
        const url = '/api/security-checker/' + action;
        const target = { account, repo, project, ...source };
        if (action === 'issue-preview') setPreview(await call<IssuePreview>('POST', url, target));
        else setResult(await call<IssueResult>('POST', url, { ...target, digest: preview?.digest }));
      }
    } catch (e) {
      setPreview(undefined);
      setError((e as Error).message);
    } finally { setBusy(false); }
  }
  return <div className="sc-issue">
    {!catalog ? <button className="reload" disabled={locked} onClick={() => void run('projects')}>GitHub 이슈 작성</button> : <>
      <strong>Git Tracker · ProjectsV2</strong>
      {catalog.errors.map(message => <small key={message}>{message}</small>)}
      <label>비공개 보드 선택<select disabled={locked || !!result} value={project} onChange={e => {
        setProject(e.target.value); setPreview(undefined); setError('');
      }}>
        <option value="">{catalog.projects.some(p => !p.closed) ? '보드를 선택하세요' : '열린 보드 없음 · GT 권한 확인'}</option>
        {catalog.projects.filter(p => !p.closed).map(p => <option key={p.id} value={p.id}>{p.owner} / {p.title} #{p.number}</option>)}
      </select></label>
      {!preview && <button disabled={locked || !project} onClick={() => void run('issue-preview')}>미리보기</button>}
      {preview && !result && <>
        <small>{repo} → {preview.board}</small>
        {preview.existing ? <p>기존 이슈 {link(preview.existing)}의 내용을 유지하고 보드에 연결합니다.</p> : <>
          <strong>{preview.title}</strong><pre>{preview.body}</pre>
          <small>저장소 구성원에게 공개됩니다. 비밀값과 개인정보가 없는지 확인하세요.</small>
        </>}
        <button className="scan" disabled={locked} onClick={() => void run('issue')}>{preview.existing ? '기존 이슈 연결' : '이 내용으로 이슈 1건 생성 및 연결'}</button>
      </>}
      {result && <p role="status">{link(result.issue)} · {result.linked ? '보드 연결 완료' : '이슈는 있으나 보드 연결 미확인'}
        {!result.linked && <button disabled={locked} onClick={() => { setResult(undefined); setPreview(undefined); void run('issue-preview'); }}>연결 다시 준비</button>}
      </p>}
      <button disabled={busy} onClick={() => { setCatalog(undefined); setPreview(undefined); setResult(undefined); setProject(''); setError(''); }}>닫기</button>
    </>}
    {busy && <small role="status">처리 중…</small>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
