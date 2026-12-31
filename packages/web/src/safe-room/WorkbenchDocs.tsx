import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Modal from './Modal';
import { renderNote } from './markdown';
import { ReviewPanel } from '../workbench/ReviewPanel';
import { copyLabel, isDoc, ref, workbench, requestedFile, type FileRef, type Workbench } from '../workbench/api';
import './workbench.css';

export function WorkbenchDocs({ close }: { close: () => void }) {
  const [spaces, setSpaces] = useState<Workbench[]>([]);
  const [file, setFile] = useState<FileRef>();
  const [query, search] = useState('');
  const [body, setBody] = useState('');
  const [issue, tell] = useState('');
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    let live = true;
    workbench<{ spaces: Workbench[] }>('list', {})
      .then(async ({ spaces }) => {
        if (!live) return;
        setSpaces(spaces);
        const requested = await requestedFile(spaces);
        if (!live) return;
        if (requested && isDoc(requested.path)) setFile(requested);
        else if (!spaces.length) tell('BP에서 저장소를 추가하세요.');
      })
      .catch((e) => {
        if (live) tell(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!file) return;
    let live = true;
    setBody('');
    tell('');
    workbench<{ code: string }>('file', ref(file))
      .then((result) => {
        if (live) setBody(result.code);
      })
      .catch((e) => {
        if (live) tell(e.message);
      });
    return () => {
      live = false;
    };
  }, [file]);
  useLayoutEffect(() => {
    const root = article.current;
    if (!root || !file) return;
    // Repository Markdown is external input. Keep raw HTML and images inert.
    const safe = body.replace(/</g, '&lt;').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    renderNote(root, safe, file.path, new Set(file.space.files.filter(isDoc)));
    for (const element of root.querySelectorAll('img,video,audio,iframe,object,embed')) element.remove();
    for (const a of root.querySelectorAll('a'))
      if (!a.dataset.note && !a.getAttribute('href')?.startsWith('#')) a.removeAttribute('href');
    root.scrollTop = 0;
  }, [body, file]);
  return (
    <Modal title="제품 작업대" className="sr-workbench" onClose={close}>
      <div className="sr-workbench-grid" data-ui-id="safe-room.workbench" data-ui-info="복제본의 docs와 검토 기록">
        <aside>
          <input
            aria-label="작업대 문서 검색"
            placeholder="문서 경로 검색"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {spaces.map((space) => (
            <details key={space.id} open>
              <summary>
                {space.repo}
                <small>
                  {space.branch} · {space.commit.slice(0, 8)}{copyLabel(space)}
                </small>
              </summary>
              {space.files
                .filter((path) => isDoc(path) && path.toLowerCase().includes(query.toLowerCase()))
                .map((path) => (
                  <button
                    key={path}
                    aria-pressed={file?.space.id === space.id && file.path === path}
                    onClick={() => setFile({ space, path })}
                  >
                    {path}
                  </button>
                ))}
            </details>
          ))}
        </aside>
        <section className="sr-workbench-main">
          {file && (
            <header>
              {file.space.repo} · {file.space.commit.slice(0, 8)}
              <small>{file.path}</small>
            </header>
          )}
          {issue ? (
            <p role="alert">{issue}</p>
          ) : file ? (
            <article
              className="sr-reader"
              ref={article}
              onClick={(e) => {
                const link = (e.target as Element).closest('a');
                if (!link) return;
                e.preventDefault();
                const path = link.dataset.note;
                if (path && isDoc(path) && file.space.files.includes(path)) setFile({ space: file.space, path });
                else if (link.hash) document.getElementById(link.hash.slice(1))?.scrollIntoView();
              }}
            />
          ) : (
            <p>왼쪽에서 문서를 선택하세요.</p>
          )}
        </section>
        {file && <ReviewPanel key={file.space.id + file.path} file={file} author="safeRoom" />}
      </div>
    </Modal>
  );
}
