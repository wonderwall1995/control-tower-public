import { useState } from 'react';
import { ref, type FileRef } from '../workbench/api';
import { bp } from './useBoard';

type Found = {
  uses: { specifier: string; target?: string; names: string[] }[];
  usedBy: { path: string; names: string[]; lines: number[] }[];
};

/** What the open file takes from others and who takes from it, read from the code's import statements. */
export function Relations({ file, show }: { file: FileRef; show: (at: { path: string; start: number; end: number }) => void }) {
  const [found, setFound] = useState<Found>();
  const [error, setError] = useState('');
  function load() {
    if (found) return;
    setError('');
    bp<Found>('relations', ref(file)).then(setFound).catch((e: Error) => setError(e.message));
  }
  const names = (list: string[]) => list.filter((n) => n !== 'NamespaceObject').map((n) => (n === 'Default' || n === 'default' ? '기본 내보내기' : n)).join(', ') || '전체';
  const at = (path: string, line: number) => show({ path, start: line, end: line });
  return (
    <details className="bp-part bp-relations" data-ui-id="blue-print.relations" data-ui-info="열린 파일이 가져다 쓰는 것과 가져다 쓰는 곳"
      onToggle={(e) => { if (e.currentTarget.open) load(); }}>
      <summary><strong>파일 관계</strong></summary>
      {error && <p role="alert">{error}</p>}
      {!found ? !error && <small>저장소를 읽는 중…</small> : (
        <>
          <strong>이 파일이 가져다 쓰는 것 · {found.uses.length}</strong>
          {found.uses.map((use, i) => use.target
            ? <button key={i} title={use.target} onClick={() => at(use.target!, 1)}>{use.target.split('/').at(-1)} · {names(use.names)}</button>
            : <small key={i}>{use.specifier} (바깥) · {names(use.names)}</small>)}
          <strong>이 파일을 가져다 쓰는 곳 · {found.usedBy.length}</strong>
          {!found.usedBy.length && <small>찾지 못했습니다. 화면 연결처럼 import 없이 쓰는 곳은 보이지 않습니다.</small>}
          {found.usedBy.map((user) => (
            <div key={user.path} className="bp-row">
              <button title={user.path} onClick={() => at(user.path, user.lines[0] ?? 1)}>{user.path.split('/').at(-1)} · {names(user.names)}</button>
              {user.lines.map((line) => <button key={line} title={line + '행에서 사용'} onClick={() => at(user.path, line)}>{line}행</button>)}
            </div>
          ))}
        </>
      )}
    </details>
  );
}
