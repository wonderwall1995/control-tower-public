import { LeftToggle } from '../LeftToggle';
import { SettingsButton } from '../settings/SettingsButton';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Eye, EyeOff, Globe, KanbanSquare, RefreshCw } from 'lucide-react';
import type { MyComment, PullDocument, PullItem, PullList, PullState, PullSummary, SyncStatus } from '@control-tower/shared/git-tracker.ts';
import { toast } from '../toast';
import { RightResizer, useRightWidth } from '../rightSidebar';
import { call, pullUrl } from './api';
import Board from './Board';
import { Repositories } from './Repositories';
import { ChangesPanel, History } from './Changes';
import gtLogo from '../assets/logos/gt.png';
import './style.css';
import { branchPull } from '../branchPull';
import { FeatureHome } from '../help/FeatureHome';

// PR (REQ-0024): GitHub pull requests kept as a read-only archive. GitHub's activity cannot be edited
// or deleted here; hiding an item is only a view choice on this page. My comments sit between them in time; the memo is on the right.
const ui = (id: string, info: string) => ({ 'data-ui-id': id, 'data-ui-info': info });
const KIND: Record<string, string> = { comment: '코멘트', review: '리뷰', line_comment: '코드 코멘트', commit: '커밋', event: '이벤트' };
const STATE: Record<PullState, string> = { open: '열림', closed: '닫힘', merged: '병합됨' };
const time = (iso: string) => new Date(iso).toLocaleString('ko-KR');

type Entry = { at: string; order: number; item?: PullItem; mine?: MyComment };

function Composer({ onSave, onCancel, initial = '', label }: { onSave: (body: string) => Promise<void>; onCancel: () => void; initial?: string; label: string }) {
  const [body, setBody] = useState(initial);
  const [busy, setBusy] = useState(false);
  return <form className="gt-composer" onSubmit={async e => { e.preventDefault(); if (!body.trim()) return; setBusy(true); try { await onSave(body.trim()); } finally { setBusy(false); } }} {...ui('git-tracker.doc.composer', '내 코멘트 쓰기(GitHub에는 올라가지 않음)')}>
    <textarea autoFocus rows={3} value={body} onChange={e => setBody(e.target.value)} aria-label={label}/>
    <div><button type="button" onClick={onCancel}>취소</button><button type="submit" disabled={busy || !body.trim()}>{busy ? '저장 중…' : '저장'}</button></div>
  </form>;
}

function Document({ doc, reload }: { doc: PullDocument; reload: () => Promise<void> }) {
  const p = doc.pull;
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [showHidden, setShowHidden] = useState(false);
  // The open composer is a slot ('start', 'item:<id>', 'end'), not a time: two items at the same instant get one composer each.
  const [composeAt, setComposeAt] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => { setHidden(new Set()); setComposeAt(null); setEditing(null); }, [p.repository, p.number]);
  // Read-only items first at the same instant, so a comment anchored to an item comes right after it.
  const entries = useMemo<Entry[]>(() => [...doc.items.map(item => ({ at: item.occurredAt, order: 0, item })), ...doc.comments.map(mine => ({ at: mine.anchorAt, order: 1, mine }))]
    .sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order), [doc]);
  const addComment = async (body: string, anchorAt: string) => {
    try { await call('POST', `${pullUrl(p.repository, p.number)}/comments`, { body, anchorAt }); setComposeAt(null); await reload(); }
    catch (error) { toast.error((error as Error).message); }
  };
  // 'end' is the slot after everything: its time is taken when the comment is saved.
  const composer = (slot: string, anchorAt: string | null) => composeAt === slot
    ? <Composer label="이 자리에 코멘트" onSave={body => addComment(body, anchorAt ?? new Date().toISOString())} onCancel={() => setComposeAt(null)}/>
    : <button type="button" className="gt-insert" onClick={() => setComposeAt(slot)} {...ui('git-tracker.doc.insert', '이 자리(시간)에 내 코멘트 넣기')}>+ 여기에 코멘트</button>;
  const toggle = (id: number) => setHidden(old => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return <article className="gt-doc" {...ui('git-tracker.doc', 'PR 보관 문서: GitHub 활동(읽기 전용)과 내 코멘트')}>
    <header className="gt-doc-head">
      <h1>{p.title} <span className="gt-num">#{p.number}</span></h1>
      <p><span className={`gt-state gt-state-${p.state}`}>{p.draft ? '초안 · ' : ''}{STATE[p.state]}</span> {p.repository} · {p.author} · {p.headRef} → {p.baseRef} ·
        <a href={p.url} target="_blank" rel="noreferrer"> GitHub에서 보기</a></p>
      <p className="gt-muted">만듦 {time(p.createdAt)} · GitHub 변경 {time(p.updatedAt)} · 보관 {p.syncedAt ? time(p.syncedAt) : '-'}
        {p.descriptionVersions > 0 && <> · <span title="GitHub에서 제목·설명이 바뀌어 이전 것을 보관함">설명 수정됨 {p.descriptionVersions}</span></>}</p>
      {!p.timelineComplete && <p className="gt-warn" {...ui('git-tracker.doc.partial', '타임라인이 수집 한도를 넘어 일부만 보관됨')}>GitHub 활동이 수집 한도(2,000개)를 넘어 앞부분만 보관했습니다.</p>}
      <div className="gt-doc-tools">
        <label {...ui('git-tracker.doc.show-hidden', '숨긴 항목도 보기(화면에서만)')}><input type="checkbox" checked={showHidden} onChange={e => setShowHidden(e.target.checked)}/> 숨긴 항목 보기 ({hidden.size})</label>
      </div>
    </header>
    <section className="gt-body" {...ui('git-tracker.doc.body', 'PR 본문(읽기 전용)')}><div className="gt-text">{p.body || '(본문 없음)'}</div></section>
    {p.descriptionVersions > 0 && <History pull={p} count={p.descriptionVersions}/>}
    {composer('start', p.createdAt)}
    <ol className="gt-timeline" {...ui('git-tracker.doc.timeline', '시간순: GitHub 활동(읽기 전용)과 내 코멘트')}>
      {entries.map(entry => {
        if (entry.item) {
          const item = entry.item, isHidden = hidden.has(item.id);
          if (isHidden && !showHidden) return <li key={`i${item.id}`} className="gt-hidden-line"><button type="button" onClick={() => toggle(item.id)}>숨긴 {KIND[item.kind] ?? item.kind} · {item.author} · {time(item.occurredAt)} — 보이기</button></li>;
          return <li key={`i${item.id}`} className={`gt-item gt-item-${item.kind}${isHidden ? ' is-hidden' : ''}`} {...ui('git-tracker.doc.item', 'GitHub 활동(읽기 전용, 고치거나 지울 수 없음)')}>
            <div className="gt-item-head">
              <span className="gt-kind">{KIND[item.kind] ?? item.kind}{item.kind === 'review' && item.data.state ? ` · ${String(item.data.state)}` : ''}</span>
              <strong>{item.author || '-'}</strong> <time dateTime={item.occurredAt}>{time(item.occurredAt)}</time>
              {item.kind === 'line_comment' && <code>{String(item.data.path ?? '')}{item.data.line ? `:${String(item.data.line)}` : ''}</code>}
              {item.versions > 0 && <span className="gt-muted" title="GitHub에서 본문이 바뀌어 이전 본문을 보관함">수정됨 {item.versions}</span>}
              {item.url && <a href={item.url} target="_blank" rel="noreferrer">↗</a>}
              <button type="button" className="gt-eye" aria-label={isHidden ? '보이기' : '숨기기'} title="화면에서만 숨김(저장하지 않음)" onClick={() => toggle(item.id)}>{isHidden ? <Eye size={14}/> : <EyeOff size={14}/>}</button>
            </div>
            {item.body && <div className="gt-text">{item.body}</div>}
            {item.versions > 0 && <History pull={p} itemId={item.id} count={item.versions}/>}
            {composer(`item:${item.id}`, item.occurredAt)}
          </li>;
        }
        const mine = entry.mine!;
        return <li key={`c${mine.id}`} className="gt-item gt-mine" {...ui('git-tracker.doc.mine', '내 코멘트(control-tower에만 있음)')}>
          <div className="gt-item-head"><span className="gt-kind gt-kind-mine">내 코멘트</span><time dateTime={mine.anchorAt}>{time(mine.anchorAt)}</time>
            {mine.updatedAt !== mine.createdAt && <span className="gt-muted">고침 {time(mine.updatedAt)}</span>}
            <button type="button" onClick={() => setEditing(mine.id)}>고치기</button>
            <button type="button" onClick={async () => { try { await call('DELETE', `/api/git-tracker/comments/${mine.id}`); await reload(); } catch (error) { toast.error((error as Error).message); } }}>지우기</button>
          </div>
          {editing === mine.id
            ? <Composer label="내 코멘트 고치기" initial={mine.body} onCancel={() => setEditing(null)} onSave={async body => { try { await call('PATCH', `/api/git-tracker/comments/${mine.id}`, { body }); setEditing(null); await reload(); } catch (error) { toast.error((error as Error).message); } }}/>
            : <div className="gt-text">{mine.body}</div>}
        </li>;
      })}
    </ol>
    {composer('end', null)}
  </article>;
}

/** One save chain per memo URL, shared by every Memo instance (the page can switch pull requests mid-save). */
const memoChains = new Map<string, Promise<void>>();

function Memo({ doc }: { doc: PullDocument }) {
  const [body, setBody] = useState(doc.memo);
  const [state, setState] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const timer = useRef<number>(undefined);
  // The unsaved text with the pull request it belongs to: switching pull requests saves it there at once (REQ-0024 review).
  const pending = useRef<{ url: string; text: string } | null>(null);
  const url = `${pullUrl(doc.pull.repository, doc.pull.number)}/memo`;
  // Saves of one pull request's memo are chained, so an earlier slow save cannot land after a later one (REQ-0024 review).
  const latest = useRef(doc.memo);
  const save = useCallback((target: { url: string; text: string }, current: boolean) => {
    if (current) setState('saving');
    const run = (memoChains.get(target.url) ?? Promise.resolve()).then(async () => {
      try {
        await call('PUT', target.url, { body: target.text });
        if (current && latest.current === target.text) setState('saved');
      } catch (error) { if (current) setState('error'); toast.error(`메모 저장 실패: ${(error as Error).message}`); }
    });
    memoChains.set(target.url, run);
    void run.finally(() => { if (memoChains.get(target.url) === run) memoChains.delete(target.url); });
    return run;
  }, []);
  useEffect(() => {
    setBody(doc.memo); setState('saved'); latest.current = doc.memo;
    return () => {
      window.clearTimeout(timer.current);
      if (pending.current) { void save(pending.current, false); pending.current = null; }
    };
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps
  return <section className="gt-memo" {...ui('git-tracker.right.memo', '이 PR의 메모(자동 저장, control-tower에만 있음)')}>
    <h3>메모 <small>{{ saved: '저장됨', dirty: '입력 중', saving: '저장 중…', error: '저장 실패' }[state]}</small></h3>
    <textarea value={body} placeholder="범위·판정·확인할 것" onChange={e => {
      const text = e.target.value;
      setBody(text); setState('dirty'); latest.current = text;
      pending.current = { url, text };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { const target = pending.current; pending.current = null; if (target) void save(target, true); }, 800);
    }}/>
  </section>;
}

export default function GitTrackerPage({ active }: { active: boolean }) {
  const rightWidth = useRightWidth();
  const [leftClosed, setLeftClosed] = useState(false);
  const [view, setView] = useState<'home' | 'doc' | 'board' | 'repositories' | 'compare'>('home');
  const [showFiles, setShowFiles] = useState(false);
  const [homeClicks, setHomeClicks] = useState(0);
  const [pulls, setPulls] = useState<PullSummary[]>([]);
  const [truncated, setTruncated] = useState(false);
  const docRequest = useRef(0);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [catalog, setCatalog] = useState<{ repos: string[]; login: string; complete: boolean; account: string } | null>(null);
  const [catalogError, setCatalogError] = useState('');
  const catalogRequest = useRef(0);
  const repos = catalog?.repos ?? [];
  const loadRepositories = useCallback(async () => {
    const request = ++catalogRequest.current;
    setCatalogError('');
    try {
      const next = await call<NonNullable<typeof catalog>>('POST', '/api/git-tracker/repositories');
      if (request === catalogRequest.current) setCatalog(next);
    } catch (e) {
      if (request === catalogRequest.current) {
        setCatalog(null);
        setCatalogError((e as Error).message);
      }
    }
  }, []);
  useEffect(() => { if (active) void loadRepositories(); }, [active, loadRepositories]);
  const [repo, setRepo] = useState('');
  const [state, setState] = useState<PullState | ''>('open');
  const [selected, setSelected] = useState<{ repository: string; number: number } | null>(null);
  const [doc, setDoc] = useState<PullDocument | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const listRequest = useRef(0);
  const loadList = useCallback(async () => {
    const request = ++listRequest.current;
    const params = new URLSearchParams();
    if (repo) params.set('repository', repo);
    if (state) params.set('state', state);
    try {
      const [list, sync] = await Promise.allSettled([
        call<PullList>('GET', `/api/git-tracker/pulls?${params}`),
        call<SyncStatus>('GET', '/api/git-tracker/status'),
      ]);
      if (request !== listRequest.current) return;
      if (sync.status === 'fulfilled') setStatus(sync.value);
      if (list.status === 'fulfilled') {
        setPulls(list.value.pulls);
        setTruncated(list.value.truncated);
      }
      const failed = [list, sync].find(r => r.status === 'rejected');
      setError(failed?.status === 'rejected' ? failed.reason.message : null);
    } catch (e) { if (request === listRequest.current) setError((e as Error).message); }
  }, [repo, state]);
  // The pull request selected now, readable from late callbacks (a sync answer arriving after the user moved on).
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const isSelected = (target: { repository: string; number: number } | null) =>
    target !== null && selectedRef.current?.repository === target.repository && selectedRef.current.number === target.number;
  const loadDoc = useCallback(async (target = selectedRef.current) => {
    if (!target) return;
    // Shown only if it is the latest request AND still the selected pull request (REQ-0024 review).
    const request = ++docRequest.current;
    setDocError(null);
    try { const next = await call<PullDocument>('GET', pullUrl(target.repository, target.number)); if (request === docRequest.current && isSelected(target)) setDoc(next); }
    catch (e) { if (request === docRequest.current && isSelected(target)) setDocError((e as Error).message); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!active) return; const timer = window.setInterval(() => void loadList(), 30_000); return () => window.clearInterval(timer); }, [active, loadList]);
  useEffect(() => { void loadDoc(selected); }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const syncNow = async (target = repo) => {
    setSyncing(true);
    try {
      if (target) {
        const result = await call<{ pulls: number; updated: number }>('POST', `/api/git-tracker/repositories/${target}/sync`);
        toast.success(`${target} · 최근 PR ${result.pulls}개 확인, ${result.updated}개 갱신`);
      } else {
        const result = await call<SyncStatus>('POST', '/api/git-tracker/sync');
        if (result.lastError) toast.error(result.lastError); else toast.success(result.message);
      }
      if (target === repo) await loadDoc(selectedRef.current);
    } catch (e) { toast.error((e as Error).message); }
    finally { setSyncing(false); }
  };
  useEffect(() => {
    if (active && !syncing) void loadList();
  }, [active, syncing, loadList]);
  const chooseRepository = (next: string) => {
    setRepo(next);
    setPulls([]);
    setTruncated(false);
    setSelected(null);
    setDoc(null);
    setState('');
    setView('home');
    if (next) void syncNow(next);
  };
  // Choosing a pull request pulls it (DEC-0081). On failure the archived record stays: keeping it is what GT is for.
  const pullOne = async (target: { repository: string; number: number }) => {
    try {
      await branchPull(target.repository, `PR #${target.number}`,
        () => call<{ added: number; changed: number }>('POST', `${pullUrl(target.repository, target.number)}/sync`),
        r => `새 활동 ${r.added}개, 바뀐 본문 ${r.changed}개`);
    } catch { return; } // branchPull has already said why.
    if (isSelected(target)) await loadDoc(target);
    await loadList();
  };
  const syncOne = async () => { if (selected) await pullOne(selected); };
  function openPull(repository: string, number: number) {
    setShowFiles(false);
    setDocError(null);
    setSelected({ repository, number });
    setDoc(old => old?.pull.repository === repository && old.pull.number === number ? old : null);
    setView('doc');
    void pullOne({ repository, number });
  }
  const showRight = view === 'doc' && doc;
  useEffect(() => {
    if (catalog && repo && !catalog.repos.includes(repo)) setRepo('');
  }, [catalog, repo]);
  useEffect(() => {
    if (!repo && view === 'compare') setView('home');
  }, [repo, view]);
  return <div className="gt-root" data-right={showRight ? undefined : 'closed'} data-left={leftClosed ? 'closed' : undefined} style={{ '--ct-right': `${rightWidth}px` } as CSSProperties} {...ui('git-tracker', 'PR: GitHub PR 감시·보관과 BTS 보드')}>
    <aside className={leftClosed ? 'gt-left ct-left-closed' : 'gt-left'} {...ui('git-tracker.left', 'PR 왼쪽 사이드바: 동기화·보드·설정·PR 목록')}>
      <header className="gt-brand ct-left-head" {...ui('git-tracker.left.header', 'PR Header')}>
        <button type="button" className="gt-home" title="처음 화면으로" onClick={() => { setView('home'); setSelected(null); setDoc(null); setHomeClicks(n => n + 1); }} {...ui('git-tracker.left.header.home', '아이콘·이름: 처음 화면으로')}>
          <span className="gt-brand-symbol"><Globe size={16} strokeWidth={1.7}/></span><span className="gt-brand-name">GIT-TRACKER</span></button>
        <SettingsButton tab="gt" name="GT" uiId="git-tracker.left.header.settings"/>
        <LeftToggle id="git-tracker.left.header.collapse" collapsed={leftClosed} onToggle={() => setLeftClosed(!leftClosed)}/>
      </header>
      <div className="gt-actions">
        <button type="button" disabled={syncing} aria-pressed={view === 'repositories'} onClick={() => setView('repositories')} {...ui('git-tracker.left.repositories', 'GitHub 저장소 관리')}>저장소</button>
        <button type="button" onClick={() => void syncNow()} disabled={syncing} title={repo || '열어 본 저장소 동기화'} {...ui('git-tracker.left.sync', '선택한 저장소 동기화')}><RefreshCw size={14} className={syncing ? 'gt-spin' : ''}/> {repo ? '이 저장소 동기화' : '동기화'}</button>
        <button type="button" aria-pressed={view === 'board'} onClick={() => setView('board')} {...ui('git-tracker.left.board', 'BTS 보드(GitHub ProjectsV2)')}><KanbanSquare size={14}/> 보드</button>
      </div>
      <p className="gt-sync" title={status?.errors.join('\n') || undefined} {...ui('git-tracker.left.status', '동기화 상태')}>{catalogError || (catalog && !catalog.complete ? '저장소 목록 일부만 표시됩니다.' : error) || (status ? `${status.message}${status.lastRunAt ? ` · ${time(status.lastRunAt)}` : ''}` : '상태 확인 중…')}</p>
      <div className="gt-filters">
        <select value={repo} disabled={syncing} onChange={e => chooseRepository(e.target.value)} aria-label="저장소" {...ui('git-tracker.left.repo', '저장소 필터·동기화 대상')}><option value="">전체 보관함</option>{repos.map(r => <option key={r}>{r}</option>)}</select>
        <select value={state} disabled={syncing} onChange={e => setState(e.target.value as PullState | '')} aria-label="상태" {...ui('git-tracker.left.state', '상태 필터')}><option value="">전체</option><option value="open">열림</option><option value="merged">병합됨</option><option value="closed">닫힘</option></select>
      </div>
      {repo && <button className="gt-compare" aria-pressed={view === 'compare'} onClick={() => setView('compare')} {...ui('git-tracker.left.compare', '선택한 저장소의 커밋 비교')}>커밋 비교</button>}
      <ol className="gt-list" {...ui('git-tracker.left.list', '보관한 PR(최근 변경순)')}>
        {pulls.map(p => <li key={`${p.repository}#${p.number}`}>
          <button type="button" aria-current={selected?.repository === p.repository && selected.number === p.number ? 'true' : undefined}
            onClick={() => openPull(p.repository, p.number)}>
            <span className="gt-list-title"><span className={`gt-dot gt-state-${p.state}`}/>#{p.number} {p.title}</span>
            <small>{p.repository} · {p.author} · {time(p.updatedAt)}{p.comments ? ` · 내 코멘트 ${p.comments}` : ''}{p.memo ? ' · 메모' : ''}</small>
          </button>
        </li>)}
        {truncated && <li className="gt-muted gt-empty">최근 {pulls.length}개만 보입니다. 저장소·상태로 좁히세요.</li>}
        {!pulls.length && !error && <li className="gt-muted gt-empty">{syncing ? 'PR을 불러오는 중…' : !repos.length ? 'Settings → GT에서 GitHub 계정을 확인하세요.' : state ? '이 상태의 PR이 없습니다. 상태를 전체로 바꾸거나 동기화하세요.' : '보관한 PR이 없습니다. 저장소를 선택하세요.'}</li>}
      </ol>
    </aside>
    <main className="gt-main" {...ui(`git-tracker.${view}`, { home: 'PR 처음 화면', doc: 'PR 보관 문서', board: 'BTS 보드', repositories: '저장소 관리', compare: '커밋 비교' }[view])}>
      {view === 'compare' && repo && <ChangesPanel key={repo} repo={repo}/>}
      {view === 'repositories' && <Repositories repos={repos} login={catalog?.login ?? ''} onRefresh={loadRepositories} onOpen={chooseRepository}/>}
      {view === 'home' && <FeatureHome feature="gt" reset={homeClicks} onDefault={() => setView('repositories')}>{open => <div className="gt-home-view"><img onClick={open} className="gt-logo" src={gtLogo} alt="GT 홈 그림: 버드나무 숲속 하얀 집과 꽃길" title="왼쪽에서 PR을 고르면 GitHub 활동을 시간순 보관 문서로 봅니다" {...ui('git-tracker.home.logo', 'GT 홈 그림(PR을 고르기 전)')}/></div>}</FeatureHome>}
      {view === 'doc' && (doc ? <>
        <div className="gt-doc-bar">
          <button type="button" aria-pressed={showFiles} onClick={() => setShowFiles(!showFiles)} {...ui('git-tracker.doc.files', 'PR 변경 파일과 보관 문서 전환')}>{showFiles ? '보관 문서' : '변경 파일'}</button>
          <button type="button" onClick={() => void syncOne()} {...ui('git-tracker.doc.sync', '이 PR 지금 동기화')}><RefreshCw size={13}/> 이 PR 동기화</button>
        </div>
        {showFiles && <ChangesPanel key={doc.pull.syncedAt} repo={doc.pull.repository} pull={doc.pull}/>}
        <div hidden={showFiles}><Document doc={doc} reload={loadDoc}/></div>
      </> : <div className="gt-pad">
        <p role="status">{docError ?? '불러오는 중…'}</p>
        {docError && selected && <button onClick={() => void syncOne()}>이 PR 동기화</button>}
      </div>)}
      {view === 'board' && <Board key={catalog?.account} repos={repos} onOpenPull={(repository, number) => {
        const matching = repos.find(r => r.toLowerCase() === repository.toLowerCase());
        setRepo(matching ?? '');
        setState('');
        openPull(matching ?? repository, number);
      }}/>}
    </main>
    {showRight && <aside className="gt-right" {...ui('git-tracker.right', 'PR 오른쪽 사이드바: 메모')}><RightResizer id="git-tracker.right.resize"/><Memo doc={doc}/></aside>}
  </div>;
}
