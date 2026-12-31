import { useEffect, useRef, useState } from 'react';
import { bp } from './useBoard';
import { readNotes, writeNotes, type Note } from './notesYaml';
import type { Workbench } from './Workbench';

/** Where older versions kept the notes of every repository. */
const browserKey = 'control-tower:blue-print:notes';

/** A repository's file notes, saved by Control Tower in data/blue-print. */
export function useNotes(space: Workbench) {
  const [notes, setNotes] = useState<Note[]>();
  const [error, setError] = useState('');
  const revision = useRef<string | null>(null);
  const queue = useRef(Promise.resolve());

  function save(next: Note[]) {
    setNotes(next);
    const yaml = writeNotes(next);
    queue.current = queue.current.then(async () => {
      try {
        revision.current = (await bp<{ revision: string }>('notes', { id: space.id, text: yaml, revision: revision.current })).revision;
        setError('');
      } catch (e) {
        setError((e as Error).message);
      }
    });
  }

  useEffect(() => {
    let live = true;
    bp<{ text: string | null; revision: string | null }>('notes', { id: space.id })
      .then((data) => {
        if (!live) return;
        revision.current = data.revision;
        if (data.text !== null) return setNotes(readNotes(data.text));
        // Nothing saved yet: move this repository's notes out of the browser once. The browser copy stays.
        let old: Note[] = [];
        try {
          old = readNotes(localStorage.getItem(browserKey) ?? 'version: 1\nfiles: []').filter((n) => n.repository === space.repo);
        } catch {
          setError('브라우저에 남은 주석을 읽지 못했습니다.');
        }
        if (old.length) save(old);
        else setNotes([]);
      })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [space.id]);

  return { notes, save, error };
}
