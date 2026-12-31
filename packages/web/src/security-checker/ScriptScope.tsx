import { useEffect, useRef, useState } from 'react';
import { parentFolders, defaultExclusions, type FolderPreview } from '@control-tower/shared/script-scan.ts';
import { call } from '../git-tracker/api';
import { branchPull } from '../branchPull';

type Props = {
  account: string; repo: string; close: () => void;
  start: (scope: { branch: string; head: string; excludedFolders: string[]; external: boolean }) => void;
};

function defaultPaths(preview: FolderPreview) {
  return new Set(preview.folders.filter(f => defaultExclusions.includes(f.path.split('/').at(-1)!.toLowerCase())).map(f => f.path));
}

export function ScriptScope({ account, repo, close, start }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [branches, setBranches] = useState<{ names: string[]; complete: boolean }>();
  const [branch, setBranch] = useState('');
  const [preview, setPreview] = useState<FolderPreview>();
  const [excluded, setExcluded] = useState(new Set<string>());
  const [external, setExternal] = useState(false);
  const [error, setError] = useState('');
  const [collapsed, setCollapsed] = useState(new Set<string>());
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let live = true;
    call<{ names: string[]; complete: boolean }>('POST', '/api/security-checker/script-branches', { account, repo })
      .then(data => {
        if (!live) return;
        setBranches(data);
        setBranch(data.names[0]);
      }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; element.close(); };
  }, [account, repo]);

  useEffect(() => {
    if (!branch) return;
    let live = true;
    setPreview(undefined);
    setError('');
    branchPull(repo, branch, () => call<FolderPreview>('POST', '/api/security-checker/script-folders', { account, repo, branch }), data => data.head)
      .then(data => {
        if (!live) return;
        setPreview(data);
        setExcluded(defaultPaths(data));
        setCollapsed(new Set());
      })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [account, repo, branch]);

  const folders = [...(preview?.folders ?? [])].sort((a, b) => {
    const left = a.path.split('/'), right = b.path.split('/');
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      if (left[i] !== right[i]) return left[i].localeCompare(right[i]) || (left[i] < right[i] ? -1 : 1);
    }
    return left.length - right.length;
  });
  const parents = new Set(folders.flatMap(f => parentFolders(f.path)));
  function toggle(set: Set<string>, path: string) {
    const next = new Set(set);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  }

  return <dialog className="sc-confirm sc-scope" ref={dialog} onCancel={close} aria-labelledby="sc-scope-title"
    data-ui-id="security-checker.script.scope" data-ui-info="저장소 전체 검사 범위">
    <h2 id="sc-scope-title">Script 활용 전체 스캔</h2>
    <strong>{repo}</strong>
    <label>브랜치<select aria-label="브랜치" value={branch} disabled={!branches} onChange={event => {
      setPreview(undefined);
      setBranch(event.target.value);
    }}>
      {branches?.names.map((name, index) => <option key={name} value={name}>{name}{index === 0 ? ' · 기본' : ''}</option>)}
    </select></label>
    {branches && !branches.complete && <small role="alert">브랜치 목록 일부만 조회했습니다.</small>}
    {error ? <p role="alert">{error}</p> : !preview ? <p role="status">브랜치와 폴더 목록 조회 중…</p> : <>
      <small>커밋 {preview.head.slice(0, 12)} · Git에 등록된 파일 기준</small>
      <div className="sc-folder-heading">
        <strong>폴더별 검사 범위</strong>
        <button onClick={() => setExcluded(new Set())}>모두 포함</button>
        <button onClick={() => setExcluded(defaultPaths(preview))}>기본값</button>
      </div>
      <small>제외할 폴더를 클릭하세요</small>
      <div className="sc-folder-list" aria-label="폴더별 검사 범위">
        {folders.map(({ path, count }) => {
          const ancestors = parentFolders(path);
          if (ancestors.some(p => collapsed.has(p))) return null;
          const inherited = ancestors.some(p => excluded.has(p));
          const omitted = inherited || excluded.has(path);
          const name = path.split('/').at(-1);
          return <div key={path} className="sc-folder-row" style={{ paddingLeft: ancestors.length * 20 }}>
            {parents.has(path) ? <button className="sc-folder-arrow" aria-label={path + ' 하위 폴더'}
              aria-expanded={!collapsed.has(path)} onClick={() => setCollapsed(toggle(collapsed, path))}>
              {collapsed.has(path) ? '▸' : '▾'}
            </button> : <span className="sc-folder-arrow"/>}
            <button className="sc-folder-name" aria-label={path} aria-pressed={omitted} disabled={inherited}
              title={path} onClick={() => setExcluded(toggle(excluded, path))}>
              <span>{name}</span><small>{count}개 파일</small>
            </button>
          </div>;
        })}
        {!folders.length && <p>하위 폴더가 없습니다.</p>}
      </div>
      <label><input type="checkbox" checked={external} onChange={e => setExternal(e.target.checked)}/> 외부 의존성 감사 포함</label>
      <small>선택 시 패키지 이름과 버전을 npm 또는 PyPI에 전송합니다.</small>
    </>}
    <div className="sc-actions">
      <button onClick={close}>취소</button>
      <button className="scan" disabled={!preview || !!error} onClick={() => preview && start({
        branch, head: preview.head, excludedFolders: [...excluded], external,
      })}>스캔 시작</button>
    </div>
  </dialog>;
}
