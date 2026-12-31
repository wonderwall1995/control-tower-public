import { useCallback, useEffect, useState } from 'react';
import type { Board as BoardData, BoardItem, ProjectRef, ProjectSummary } from '@control-tower/shared/git-tracker.ts';
import { toast } from '../toast';
import { openSettings } from '../settings/SettingsPanel';
import { call } from './api';

// BTS board: GitHub ProjectsV2 (REQ-0024). Columns are the Status options; items can be created, edited, closed/reopened, labeled and moved.
const ui = (id: string, info: string) => ({ 'data-ui-id': id, 'data-ui-info': info });

function Editor({ board, item, onDone, query, repos }: {
  board: BoardData; item: BoardItem | null; onDone: (changed: boolean) => void; query: string; repos: string[];
}) {
  const [repository, setRepository] = useState(item?.repository ?? '');
  const [labelsForRepo, setLabelsForRepo] = useState(board.labels);
  useEffect(() => {
    if (!item?.repository) return;
    let active = true;
    call<BoardData>('GET', '/api/git-tracker/board' + query + '&repository=' + encodeURIComponent(item.repository))
      .then(result => { if (active) setLabelsForRepo(result.labels); })
      .catch(e => { if (active) toast.error(e.message); });
    return () => { active = false; };
  }, [item?.repository, query]);
  const url = (id?: string) => '/api/git-tracker/board/items' + (id ? '/' + id : '') + query +
    (repository ? '&repository=' + encodeURIComponent(repository) : '');
  const [title, setTitle] = useState(item?.title ?? '');
  const [body, setBody] = useState(item?.body ?? '');
  // An existing item keeps its status unless changed ('' = none); a new item starts in the first column (REQ-0024 review).
  const [status, setStatus] = useState(item ? item.statusOptionId ?? '' : board.options[0]?.id ?? '');
  const [labels, setLabels] = useState(new Set(item?.labels.map(l => l.id) ?? []));
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); toast.success(done); onDone(true); } catch (error) { toast.error((error as Error).message); } finally { setBusy(false); }
  };
  const save = () => {
    if (!item) return run(() => call('POST', url(), { title, body, ...(status ? { statusOptionId: status } : {}) }), '항목을 만들었습니다.');
    const before = new Set(item.labels.map(l => l.id));
    const change = { ...(title !== item.title ? { title } : {}), ...(body !== item.body ? { body } : {}),
      ...(status && status !== (item.statusOptionId ?? '') ? { statusOptionId: status } : {}),
      addLabelIds: [...labels].filter(id => !before.has(id)), removeLabelIds: [...before].filter(id => !labels.has(id)) };
    // Nothing changed: send nothing to GitHub.
    if (Object.keys(change).length === 2 && !change.addLabelIds.length && !change.removeLabelIds.length) { toast('바뀐 것이 없습니다.'); onDone(false); return; }
    return run(() => call('PATCH', url(item.id), change), '항목을 고쳤습니다.');
  };
  const canLabel = item && item.type !== 'DraftIssue';
  return <div className="gt-board-editor" {...ui('git-tracker.board.editor', item ? '보드 항목 고치기' : '새 보드 항목')}>
    <h3>{item ? `${item.type === 'DraftIssue' ? '초안' : `#${item.number}`} 고치기` : '새 항목'}</h3>
    {!item && <label>이슈 저장소<select value={repository} disabled={busy} onChange={e => setRepository(e.target.value)}>
      <option value="">초안으로 만들기</option>
      {repos.map(repo => <option key={repo}>{repo}</option>)}
    </select></label>}
    <label>제목<input value={title} onChange={e => setTitle(e.target.value)}/></label>
    <label>본문<textarea rows={6} value={body} onChange={e => setBody(e.target.value)}/></label>
    {board.options.length > 0 && <label>상태<select value={status} onChange={e => setStatus(e.target.value)}>{item && !item.statusOptionId && <option value="">상태 없음</option>}{board.options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
    {canLabel && labelsForRepo.length > 0 && <fieldset><legend>라벨</legend>{labelsForRepo.map(l => <label key={l.id} className="gt-label-pick">
      <input type="checkbox" checked={labels.has(l.id)} onChange={e => setLabels(old => { const next = new Set(old); if (e.target.checked) next.add(l.id); else next.delete(l.id); return next; })}/>
      <span className="gt-label" style={{ borderColor: `#${l.color}` }}>{l.name}</span></label>)}</fieldset>}
    <div className="gt-board-editor-actions">
      {item && item.type !== 'DraftIssue' && <button type="button" disabled={busy} onClick={() => run(() => call('PATCH', url(item.id), { state: item.state === 'OPEN' ? 'closed' : 'open' }), item.state === 'OPEN' ? '닫았습니다.' : '다시 열었습니다.')}>
        {item.state === 'OPEN' ? '닫기' : '다시 열기'}</button>}
      <span/>
      <button type="button" onClick={() => onDone(false)}>취소</button>
      <button type="button" disabled={busy || !title.trim()} onClick={() => void save()}>{busy ? '저장 중…' : '저장'}</button>
    </div>
  </div>;
}

const sessionOf = (editing: BoardItem | 'new') => editing === 'new' ? 'new' : editing.id;

type BoardProps = { repos: string[]; onOpenPull: (repo: string, number: number) => void };
type Catalog = { account: string; projects: ProjectSummary[]; errors: string[]; legacy: ProjectRef | null };
const projectKey = (p: ProjectRef) => `${p.ownerType}:${p.owner}:${p.number}`;

function projectFromUrl(value: string): ProjectRef | null {
  const url = URL.parse(value.trim());
  if (!url || url.origin !== 'https://github.com' || url.username || url.password) return null;
  const [, scope, owner, segment, id] = url.pathname.split('/');
  const number = Number(id);
  if ((scope !== 'orgs' && scope !== 'users') || segment !== 'projects' || !owner || !/^[a-zA-Z0-9-]{1,39}$/.test(owner)) return null;
  if (!id || !/^\d+$/.test(id) || !Number.isSafeInteger(number) || number < 1) return null;
  return { ownerType: scope === 'orgs' ? 'org' : 'user', owner, number };
}

export default function Board(props: BoardProps) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [project, setProject] = useState<ProjectRef | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    call<Catalog>('POST', '/api/git-tracker/projects').then(data => {
      if (!active) return;
      setCatalog(data);
      setProject(data.legacy ?? data.projects[0] ?? null);
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);
  if (error && !catalog) return <div className="gt-pad"><p>{error}</p><button onClick={() => openSettings('gt')}>설정 열기</button></div>;
  if (!catalog) return <p className="gt-pad">프로젝트를 불러오는 중…</p>;
  const options: ProjectRef[] = [...catalog.projects];
  if (project && !options.some(p => projectKey(p) === projectKey(project))) options.push(project);
  const query = project ? '?' + new URLSearchParams({
    account: catalog.account, ownerType: project.ownerType, owner: project.owner, number: String(project.number),
  }) : '';
  return <>
    <div className="gt-projects">
      <select aria-label="프로젝트" value={project ? projectKey(project) : ''} onChange={e => {
        setProject(options.find(p => projectKey(p) === e.target.value) ?? null);
        setError('');
      }}>
        <option value="">프로젝트 선택</option>
        {options.map(p => <option key={projectKey(p)} value={projectKey(p)}>
          {p.owner} #{p.number} {'title' in p ? String(p.title) : ''}{'closed' in p && p.closed ? ' · 닫힘' : ''}
        </option>)}
      </select>
      <form onSubmit={e => {
        e.preventDefault();
        const target = projectFromUrl(url);
        if (!target) {
          setError('GitHub 프로젝트 URL을 확인하세요.');
          return;
        }
        setProject(target);
        setUrl('');
        setError('');
      }}>
        <input aria-label="프로젝트 URL" placeholder="GitHub 프로젝트 URL" value={url} onChange={e => setUrl(e.target.value)}/>
        <button disabled={!url.trim()}>열기</button>
      </form>
      {catalog.errors.map(message => <p key={message} role="alert">{message}</p>)}
      {error && <p role="alert">{error}</p>}
    </div>
    {project && <ProjectBoard key={query} query={query} {...props}/>}
  </>;
}

function ProjectBoard({ onOpenPull, query, repos }: BoardProps & { query: string }) {
  const [board, setBoard] = useState<BoardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<BoardItem | 'new' | null>(null);
  const load = useCallback(async () => {
    try { setBoard(await call<BoardData>('GET', '/api/git-tracker/board' + query)); setError(null); } catch (e) { setError((e as Error).message); }
  }, [query]);
  useEffect(() => { void load(); }, [load]);
  if (error) return <div className="gt-pad"><p>{error}</p><button type="button" onClick={() => openSettings('gt')}>설정 열기</button></div>;
  if (!board) return <p className="gt-muted gt-pad">보드를 읽는 중…</p>;
  const columns = [...board.options.map(o => ({ id: o.id as string | null, name: o.name })), { id: null, name: '상태 없음' }];
  return <section className="gt-board" {...ui('git-tracker.board', 'GitHub ProjectsV2 보드')}>
    <header className="gt-board-head"><h2>{board.title}</h2>
      {!board.canWrite && <span>읽기 전용</span>}
      <button type="button" disabled={!board.canWrite} onClick={() => setEditing('new')} {...ui('git-tracker.board.new', '새 항목')}>+ 새 항목</button>
      <button type="button" onClick={() => void load()}>새로고침</button></header>
    {board.truncated && <p className="gt-muted">보드 항목 중 앞의 {board.items.length}개만 보입니다.</p>}
    {/* Keyed by item: switching cards starts a fresh editor, so one card's edits never go to another (REQ-0024 review). */}
    {editing && board.canWrite && <Editor query={query} repos={repos} key={sessionOf(editing)} board={board} item={editing === 'new' ? null : editing}
      onDone={changed => {
        // A late save answer from an earlier card closes only that card's editor, never the one open now (REQ-0024 review).
        const session = sessionOf(editing);
        setEditing(current => current && sessionOf(current) === session ? null : current);
        if (changed) void load();
      }}/>}
    <div className="gt-columns">
      {columns.map(column => <div key={column.id ?? 'none'} className="gt-column" {...ui('git-tracker.board.column', '상태 열')}>
        <h3>{column.name} <small>{board.items.filter(i => i.statusOptionId === column.id).length}</small></h3>
        {board.items.filter(i => i.statusOptionId === column.id).map(item => <div key={item.id} className="gt-card-wrap">
          <button type="button" disabled={!board.canWrite} className="gt-card" onClick={() => setEditing(item)} {...ui('git-tracker.board.card', '보드 항목(누르면 고치기)')}>
          <span className="gt-card-title">{item.title}</span>
          <small>{item.type === 'DraftIssue' ? '초안' : `${item.repository}#${item.number}`} · {item.state}</small>
          {item.labels.length > 0 && <span className="gt-card-labels">{item.labels.map(l => <span key={l.id} className="gt-label" style={{ borderColor: `#${l.color}` }}>{l.name}</span>)}</span>}
          </button>
          {item.type === 'PullRequest' && item.repository && item.number && <button type="button" className="gt-card-open"
            onClick={() => onOpenPull(item.repository!, item.number!)} {...ui('git-tracker.board.open-pull', 'PR 보관 문서 열기')}>PR 보기</button>}
        </div>)}
      </div>)}
    </div>
  </section>;
}
