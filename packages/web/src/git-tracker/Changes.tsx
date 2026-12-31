import { useEffect, useState } from 'react';
import type { Changes, Commit, Pull, TextVersion } from '@control-tower/shared/git-tracker.ts';
import { call, pullUrl } from './api';

export function History({ pull, itemId, count }: { pull: Pull; itemId?: number; count: number }) {
  const [versions, setVersions] = useState<TextVersion[] | null>(null);
  const [error, setError] = useState('');
  const url = pullUrl(pull.repository, pull.number) + '/versions' + (itemId ? '?itemId=' + itemId : '');
  useEffect(() => {
    setVersions(null);
    setError('');
  }, [url, count]);
  async function open() {
    setError('');
    try { setVersions(await call<TextVersion[]>('GET', url)); }
    catch (e) { setError((e as Error).message); }
  }
  return <div className="gt-history">
    <button onClick={() => versions ? setVersions(null) : void open()} aria-expanded={!!versions}>
      {versions ? '이력 닫기' : `이전 버전 ${count}개`}
    </button>
    {error && <p role="alert">{error}</p>}
    {versions?.map((v, index) => <details key={index} open={index === 0}>
      <summary>{new Date(v.replacedAt).toLocaleString()} · 교체 전 {v.title}</summary>
      <div className="gt-text">{v.body || '(본문 없음)'}</div>
    </details>)}
  </div>;
}

function FileList({ changes }: { changes: Changes }) {
  const [query, setQuery] = useState('');
  const filtered = changes.files.filter(file =>
    (file.path + ' ' + (file.previousPath ?? '')).toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="gt-files">
    <p>{changes.files.length}개 파일 {changes.mergeBase && <>· 비교 시작점 {changes.mergeBase.slice(0, 12)}</>}</p>
    {changes.partial && <p role="alert">GitHub 조회 한도에 도달했습니다. 일부 파일이 빠질 수 있습니다.</p>}
    {changes.files.length > 0 && <input type="search" placeholder="파일 경로 검색" aria-label="파일 경로 검색" value={query} onChange={e => setQuery(e.target.value)}/>}
    {!filtered.length && <p>{query ? '검색 결과가 없습니다.' : '변경 파일이 없습니다.'}</p>}
    {filtered.map(file => <details key={file.path}>
      <summary>{file.previousPath && file.previousPath + ' → '}{file.path} · {file.status} · +{file.additions} −{file.deletions}</summary>
      {file.patch ? <pre>{file.patch}</pre> : <p>GitHub에서 줄 단위 변경 내용을 제공하지 않았습니다.</p>}
    </details>)}
  </section>;
}

export function ChangesPanel({ repo, pull }: { repo: string; pull?: Pull }) {
  const [commits, setCommits] = useState<Commit[]>([]);
  const [base, setBase] = useState('');
  const [head, setHead] = useState('');
  const [result, setResult] = useState<Changes | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const url = `/api/git-tracker/repositories/${repo}`;
  const filesUrl = pull && pullUrl(repo, pull.number) + '/files';
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        if (filesUrl) {
          const changes = await call<Changes>('POST', filesUrl);
          if (active) setResult(changes);
        } else {
          const list = await call<Commit[]>('POST', url + '/commits');
          if (active) {
            setCommits(list);
            setBase(list[1]?.sha ?? '');
            setHead(list[0]?.sha ?? '');
          }
        }
      } catch (e) {
        if (active) setError((e as Error).message);
      } finally { if (active) setBusy(false); }
    };
    void load();
    return () => { active = false; };
  }, [filesUrl, url]);

  async function compare() {
    setBusy(true);
    setResult(null);
    setError('');
    try { setResult(await call<Changes>('POST', url + '/compare', { base, head })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const options = commits.map(c => <option key={c.sha} value={c.sha}>{c.sha.slice(0, 8)} · {c.date?.slice(0, 10)} · {c.subject}</option>);
  return <section className="gt-changes" data-ui-id="git-tracker.changes" data-ui-info="GitHub 변경 파일 및 커밋 비교">
    <h2>{repo} {pull && `#${pull.number} · ${pull.title}`}</h2>
    {pull ? <p>GitHub의 최신 PR 변경 · {pull.baseRef} ← {pull.headRef}</p> : <>
      <p>기본 브랜치 최근 100개 커밋 · 공통 조상부터 대상까지 비교</p>
      {commits.length < 2 && !busy && !error && <p>비교할 커밋이 부족합니다.</p>}
      {commits.length >= 2 && <>
        <label>기준<select disabled={busy} value={base} onChange={e => { setBase(e.target.value); setResult(null); }}>{options}</select></label>
        <label>대상<select disabled={busy} value={head} onChange={e => { setHead(e.target.value); setResult(null); }}>{options}</select></label>
        <button disabled={busy || base === head} onClick={compare}>비교</button>
      </>}
    </>}
    {busy && <p role="status">GitHub에서 불러오는 중…</p>}
    {error && <p role="alert">{error}</p>}
    {result && <FileList changes={result}/>}
  </section>;
}
