import { useCallback, useEffect, useRef, useState } from 'react';
import { ref, workbench, type Workbench } from '../workbench/api';
import { emptyBoard, layerOf, type Board } from './board';
import { recordActivity } from './activity';

export async function bp<T>(action: string, body: unknown): Promise<T> {
  const response = await fetch('/api/blue-print/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || 'BP API를 확인하세요. 개발 서버를 다시 시작해 주세요.');
  return data as T;
}

/** The repository's pieces, kept by Control Tower in data/blue-print. Saves run one after another. */
export function useBoard(space: Workbench | undefined) {
  const [board, setBoard] = useState<Board>();
  const [error, setError] = useState('');
  const state = useRef<{ id: string; revision: string | null }>({ id: '', revision: null });
  const queue = useRef(Promise.resolve());
  const id = space?.id, repo = space?.repo;
  const load = useCallback(async () => {
    if (!id || !repo) return;
    const data = await bp<{ board: Board | null; revision: string | null }>('board', { id });
    state.current = { id, revision: data.revision };
    setBoard(data.board ?? emptyBoard(repo));
  }, [id, repo]);
  useEffect(() => {
    setBoard(undefined);
    setError('');
    void load().catch((e: Error) => setError(e.message));
  }, [load]);
  const save = useCallback((next: Board) => {
    if (!space || state.current.id !== space.id) return;
    const target = state.current;
    setBoard(next);
    queue.current = queue.current.then(async () => {
      try {
        const data = await bp<{ revision: string }>('board', { id: space.id, board: next, revision: target.revision });
        target.revision = data.revision;
        setError('');
        recordActivity(space, 'assembly', next.target || undefined);
      } catch (e) {
        setError((e as Error).message);
        await load().catch(() => {});
      }
    });
  }, [space, load]);
  return { board: board?.repo === repo ? board : undefined, save, error };
}

export async function readSource(space: Workbench, commit: string, path: string) {
  try {
    return (await bp<{ code: string }>('file', { id: space.id, commit, path })).code.replace(/\r\n?/g, '\n');
  } catch {
    return null;
  }
}

/** The difference between the pieces' base commit and the commit being viewed. Nothing is saved. */
export function useLayer(board: Board, space: Workbench) {
  const [layer, setLayer] = useState<ReturnType<typeof layerOf> & { based: boolean }>();
  const pending = !!board.base && board.base !== space.commit;
  useEffect(() => {
    setLayer(undefined);
    if (!pending) return;
    let live = true;
    const paths = [...new Set([...board.library, ...board.draft.parts].map((p) => p.path))];
    void Promise.all(paths.map(async (path) => ({
      path,
      now: space.files.includes(path) ? await readSource(space, space.commit, path) : null,
      before: await readSource(space, board.base, path),
    }))).then((files) => {
      if (!live) return;
      // A file that should exist but could not be read must not count as deleted.
      if (files.some((f) => f.now === null && space.files.includes(f.path))) return;
      setLayer({
        ...layerOf(board, space.commit, new Map(files.map((f) => [f.path, f.now])), new Map(files.map((f) => [f.path, f.before]))),
        based: files.every((f) => f.before !== null),
      });
    });
    return () => { live = false; };
  }, [board, space, pending]);
  return { pending, layer };
}

/** First lines of a TypeScript file's top-level statements, for splitting uncovered code. */
export function useBoundaries(space: Workbench, path: string, code: string) {
  const [lines, setLines] = useState<number[]>([]);
  useEffect(() => {
    setLines([]);
    if (!/\.tsx?$/i.test(path) || !code) return;
    let live = true;
    void workbench<{ code: string; boundaries: number[] }>('file', { ...ref({ space, path }), partition: true })
      .then((source) => {
        if (live) setLines(source.boundaries.map((offset) => source.code.slice(0, offset).split(/\r\n?|\n/).length));
      })
      .catch(() => {});
    return () => { live = false; };
  }, [space, path, code]);
  return lines;
}

/** TC ids from TC-to-JSON. BP only reads them: tests are written and run elsewhere. */
export function useTcs() {
  const [ids, setIds] = useState<string[]>();
  const [error, setError] = useState('');
  async function load() {
    setError('');
    try {
      const session = await fetch('/api/tc/session').then((r) => r.json());
      if (!session.configured) throw Error('TC 설정이 없습니다. TC ID는 직접 입력할 수 있습니다.');
      const get = async (path: string) => {
        const response = await fetch(session.api + path, { headers: { 'x-tc2j-token': session.token } });
        if (!response.ok) throw Error('TC 조회에 실패했습니다.');
        return response.json();
      };
      const result: string[] = [];
      for (const suite of (await get('/state')).sources)
        for (const row of (await get('/sources/' + suite.index + '/tcs')).tcs) result.push(suite.key + '/' + row.id);
      setIds(result);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return { ids, error, load };
}
export const knownTc = (ids: string[], tc: string) => ids.some((id) => id === tc || id.endsWith('/' + tc));
