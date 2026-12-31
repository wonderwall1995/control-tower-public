import { useState, useEffect } from 'react';
import { workbench, ref, isDoc, sourceLink, type ReviewData, type Review, type FileRef } from './api';
import './review.css';

const label = { bp: 'Blue-Print', safeRoom: 'Safe-room' };
const empty: Review = { definition: '', body: '', related: '' };
export function ReviewPanel({
  file,
  author,
  initial,
}: {
  file: FileRef;
  author: 'bp' | 'safeRoom';
  initial?: Review;
}) {
  const [data, setData] = useState<ReviewData>();
  const [draft, setDraft] = useState<Review>(empty);
  const [message, tell] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, search] = useState('');
  useEffect(() => {
    let live = true;
    workbench<ReviewData>('review', ref(file))
      .then((result) => {
        if (!live) return;
        setData(result);
        setDraft(result.record[author] ?? initial ?? empty);
      })
      .catch((e) => {
        if (live) tell(e.message);
      });
    return () => {
      live = false;
    };
  }, [file, author]);
  async function save() {
    if (!data) return;
    setBusy(true);
    tell('');
    try {
      const result = await workbench<ReviewData>('review', {
        ...ref(file),
        ...draft,
        author,
        revision: data.revision,
      });
      setData({ ...result, linked: data.linked });
      tell('작업대에 저장했어요.');
    } catch (e) {
      tell((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const choices = file.space.files.filter(
    (path) =>
      path !== file.path && isDoc(path) === (author === 'bp') && path.toLowerCase().includes(query.toLowerCase()),
  );
  const other = author === 'bp' ? 'safeRoom' : 'bp';
  const peer = data?.record[other];
  return (
    <section className="ct-review" data-ui-id="workbench.review" data-ui-info="같은 커밋의 검토 기록과 연결">
      <strong>작업대 검토 · {file.space.commit.slice(0, 8)}</strong>
      <small>{file.path}</small>
      {data && (
        <>
          <label>
            한 줄 정의
            <input
              disabled={busy}
              maxLength={500}
              value={draft.definition}
              onChange={(e) => setDraft({ ...draft, definition: e.target.value })}
            />
          </label>
          <label>
            검토 내용
            <textarea
              disabled={busy}
              rows={5}
              maxLength={20000}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
          <label>
            {author === 'bp' ? '관련 문서' : '관련 코드'}
            <input
              placeholder="경로 검색"
              aria-label="연결 경로 검색"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <select
              aria-label="연결 파일"
              disabled={busy}
              value={draft.related}
              onChange={(e) => setDraft({ ...draft, related: e.target.value })}
            >
              <option value="">연결 없음</option>
              {draft.related && !choices.includes(draft.related) && <option>{draft.related}</option>}
              {choices.map((path) => (
                <option key={path}>{path}</option>
              ))}
            </select>
          </label>
          {draft.related && (
            <a href={sourceLink(file, draft.related)} target="_blank" rel="noreferrer">
              {draft.related} 열기
            </a>
          )}
          <button
            disabled={busy || (!draft.body.trim() && !draft.definition.trim() && !draft.related)}
            onClick={save}
          >
            작업대에 저장
          </button>
          {peer && (
            <article>
              <strong>{label[other]}</strong>
              <p>{peer.definition}</p>
              <p>{peer.body}</p>
              {peer.related && (
                <a href={sourceLink(file, peer.related)} target="_blank" rel="noreferrer">
                  {peer.related}
                </a>
              )}
            </article>
          )}
          {data.linked.map((link) => (
            <article key={link.author + link.path}>
              <strong>{label[link.author]}</strong>
              <a href={sourceLink(file, link.path)} target="_blank" rel="noreferrer">
                {link.path}
              </a>
              <p>{link.review.definition}</p>
              <p>{link.review.body}</p>
            </article>
          ))}
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
