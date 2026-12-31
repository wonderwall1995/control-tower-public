import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Workbench } from '../workbench/api';

type State = { folders: string[]; file: string; tabs?: string[]; pinned?: string[]; top: number; left: number };
const initial: State = { folders: [''], file: '', top: 0, left: 0 };

async function explorer(space: Workbench, state?: State) {
  const response = await fetch('/api/blue-print/explorer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: space.id, commit: space.commit, state }),
    keepalive: !!state,
  });
  if (!response.ok) throw Error('탐색 상태를 확인하세요.');
  return response.json() as Promise<{ state: State | null }>;
}

export function useExplorer(space: Workbench | undefined, filtering: boolean) {
  const nav = useRef<HTMLElement>(null);
  const [saved, setSaved] = useState<State>(initial);
  const [temporary, setTemporary] = useState<string[]>();
  const key = space && space.id + ':' + space.commit;
  const [loaded, setLoaded] = useState<string>();
  const ready = !!space && loaded === key;
  const [error, setError] = useState('');
  const latest = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<Promise<unknown>>(Promise.resolve());
  const touched = useRef(false);

  useEffect(() => {
    if (!space) return;
    let live = true;
    touched.current = false;
    setLoaded(undefined);
    setError('');
    setTemporary(undefined);
    latest.current = initial;
    setSaved(initial);
    void pending.current.then(() => explorer(space)).then(({ state }) => {
      if (!live) return;
      if (!touched.current && state) {
        latest.current = state;
        setSaved(state);
      }
      setLoaded(key);
    }).catch(() => {
      if (live) {
        setError('탐색 상태를 불러오지 못했습니다.');
        setLoaded(key);
      }
    });
    return () => {
      live = false;
      if (timer.current) flush(space);
    };
  }, [key]);

  function flush(target: Workbench) {
    clearTimeout(timer.current);
    timer.current = undefined;
    const state = latest.current;
    pending.current = pending.current.then(() => explorer(target, state)).catch(() => {
      setError('탐색 상태를 저장하지 못했습니다.');
    });
  }
  function update(patch: Partial<State>) {
    if (!space) return;
    touched.current = true;
    latest.current = { ...latest.current, ...patch };
    setSaved(latest.current);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush(space), 150);
  }
  useEffect(() => {
    function save() {
      if (space && timer.current) flush(space);
    }
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [key]);
  useLayoutEffect(() => {
    if (!filtering) {
      setTemporary(undefined);
      if (nav.current) nav.current.scrollTo(saved.left, saved.top);
    }
  }, [filtering, ready, key]);
  const folders = filtering && temporary ? temporary : saved.folders;
  function toggle(path: string) {
    const next = folders.includes(path) ? folders.filter((item) => item !== path) : [...folders, path];
    if (filtering) setTemporary(next);
    else update({ folders: next });
  }
  function scroll() {
    const node = nav.current;
    if (!node || filtering || !ready) return;
    if (node.scrollTop !== latest.current.top || node.scrollLeft !== latest.current.left)
      update({ top: node.scrollTop, left: node.scrollLeft });
  }
  const tabs = saved.tabs ?? (saved.file ? [saved.file] : []);
  return { nav, folders, toggle, scroll, ready, error, file: saved.file, tabs, pinned: saved.pinned ?? [], update };
}
