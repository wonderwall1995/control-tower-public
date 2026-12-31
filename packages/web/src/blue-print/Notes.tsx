import { useEffect, useRef, useState } from 'react';
import { Download, X, FolderOpen } from 'lucide-react';
import { useNotes } from './useNotes';
import { recordActivity } from './activity';
import { useBackdropClose } from './useBackdropClose';
import { readNotes, writeNotes, key, type Note } from './notesYaml';
import type { Workbench } from './Workbench';

export type FileRef = { space: Workbench; path: string };
function createNote(file: FileRef): Note {
  return {
    repository: file.space.repo,
    branch: file.space.branch,
    commit: file.space.commit,
    path: file.path,
    definition: '',
    body: '',
    keywords: [],
  };
}
export function Notes({ space, active, close }: { space: Workbench; active?: FileRef; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [error, tell] = useState('');
  const backdrop = useBackdropClose(close);
  const { notes: stored, save: store, error: storeError } = useNotes(space);
  const all = stored ?? [];
  const inScope = (note: Note) => note.repository === space.repo && note.commit === space.commit;
  const notes = all.filter(inScope);
  const draft = active ? createNote(active) : undefined;
  const [selected, select] = useState(draft ? key(draft) : notes[0] ? key(notes[0]) : '');
  const current = notes.find((n) => key(n) === selected) ?? (draft && key(draft) === selected ? draft : undefined);
  const list = draft && !notes.some((n) => key(n) === key(draft)) ? [draft, ...notes] : notes;
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  function save(next: Note[], action: 'note' | 'yamlLoad') {
    // Typing before the saved notes arrive would replace them.
    if (!stored) return;
    store([...all.filter((note) => !inScope(note)), ...next]);
    recordActivity(space, action, action === 'note' ? current?.path : undefined);
    tell('');
  }
  function update(patch: Partial<Note>) {
    if (!current) return;
    const next = { ...current, ...patch };
    save(notes.includes(current) ? notes.map((n) => (n === current ? next : n)) : [next, ...notes], 'note');
  }
  async function load(input: File) {
    try {
      if (input.size > 4000000) throw Error();
      const next = readNotes(await input.text());
      if (!next.length || next.some((note) => !inScope(note))) {
        tell('현재 저장소와 커밋의 주석 파일을 선택하세요.');
        return;
      }
      if (notes.length && !window.confirm('현재 주석을 파일 내용으로 교체할까요?')) return;
      save(next, 'yamlLoad');
      select(next[0] ? key(next[0]) : '');
    } catch {
      tell('Blue-Print 주석 YAML을 확인하세요.');
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([writeNotes(notes)], { type: 'application/yaml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'blue-print.yaml';
    a.click();
    recordActivity(space, 'yamlSave', a.download);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <dialog
      className="bp-dialog bp-notes"
      {...backdrop}
      ref={dialog}
      onCancel={close}
      aria-label="청사진 주석"
      data-ui-id="blue-print.notes.frame"
      data-ui-info="파일별 주석"
    >
      <div className="bp-modal-head">
        <strong>청사진 주석</strong>
        <button onClick={close} aria-label="닫기">
          <X />
        </button>
      </div>
      <div className="bp-note-actions">
        <span>{current?.repository}</span>
        <button onClick={() => file.current?.click()}>
          <FolderOpen />
          열기
        </button>
        <input
          hidden
          type="file"
          ref={file}
          accept=".yaml,.yml"
          onChange={(e) => {
            const input = e.target.files?.[0];
            e.target.value = '';
            if (input) void load(input);
          }}
        />
        <button onClick={download} disabled={!notes.length}>
          <Download />
          YAML 저장
        </button>
      </div>
      {(error || storeError) && <p role="alert">{error || storeError}</p>}
      <div className="bp-note-grid">
        <div className="bp-note-list">
          {list.map((n) => (
            <button key={key(n)} aria-pressed={key(n) === selected} title={n.path} onClick={() => select(key(n))}>
              {n.path.split('/').at(-1)}
              <small>
                {n.repository} · {n.commit.slice(0, 8)}
              </small>
            </button>
          ))}
        </div>
        {!stored ? <p role="status">{storeError || '주석을 불러오는 중…'}</p> : current ? (
          <div className="bp-note-editor">
            <label>
              한 줄 정의
              <input value={current.definition} onChange={(e) => update({ definition: e.target.value })} />
            </label>
            <label>
              본문
              <textarea value={current.body} onChange={(e) => update({ body: e.target.value })} />
            </label>
            <label>
              키워드
              <input
                key={selected}
                defaultValue={current.keywords.join(', ')}
                placeholder="쉼표로 구분"
                onChange={(e) =>
                  update({
                    keywords: e.target.value
                      .split(',')
                      .map((k) => k.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
          </div>
        ) : (
          <p>파일을 열고 주석을 작성하세요.</p>
        )}
        <div className="bp-note-ref">
          {current && (
            <>
              <strong>원본 파일</strong>
              <p>{current.path}</p>
              <small>
                {current.branch} · {current.commit.slice(0, 8)}
              </small>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
