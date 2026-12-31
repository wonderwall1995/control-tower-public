import { useEffect, useMemo, useState } from 'react';
import { ref, type FileRef } from '../workbench/api';
import { bp } from './useBoard';

/** Where each import of a file leads inside the repository, by the written module name. */
export function useImportTargets(file: FileRef, enabled: boolean) {
  const [targets, setTargets] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    setTargets(new Map());
    if (!enabled) return;
    let live = true;
    bp<{ uses: { specifier: string; target?: string }[] }>('relations', { ...ref(file), usesOnly: true })
      .then(({ uses }) => { if (live) setTargets(new Map(uses.flatMap((use) => (use.target ? [[use.specifier, use.target]] : [])))); })
      .catch(() => {}); // The file is still readable; only the links are missing.
    return () => { live = false; };
  }, [file, enabled]);
  return targets;
}

/** The module names of import lines, drawn over the code at the same place so they can be clicked. */
export function ImportLinks({ lines, links, targets, open }: {
  lines: string[];
  links: ReadonlySet<number>;
  targets: ReadonlyMap<string, string>;
  open: (path: string) => void;
}) {
  const rows = useMemo(() => [...links].sort((a, b) => a - b).flatMap((n) => {
    const line = lines[n - 1] ?? '';
    const found = [...line.matchAll(/(['"])([^'"]+)\1/g)].filter((match) => targets.has(match[2]));
    return found.map((match) => ({ n, before: line.slice(0, match.index), text: match[0], target: targets.get(match[2])! }));
  }), [lines, links, targets]);
  return (
    <div className="bp-import-layer">
      {rows.map((row) => (
        <div key={row.n + ':' + row.before.length} style={{ top: 'calc(16px + ' + (row.n - 1) + ' * var(--code-line, 22px))' }}>
          <span aria-hidden="true">{row.before}</span>
          <button type="button" title={row.target + ' 탭 열기'} onClick={() => open(row.target)}>{row.text}</button>
        </div>
      ))}
    </div>
  );
}
