import { SettingsButton } from '../settings/SettingsButton';
import { openSettings } from '../settings/SettingsPanel';
import { FactoryIcon } from '../icons';
import { Fragment, useCallback, useEffect, useState } from 'react';
import type { FactoryIncoming, FactoryMark, FactoryStatus, QueueItem } from '@control-tower/shared/api-factory/queue.ts';
import LogViewer from '../LogViewer';
import { health, list } from './health.ts';
import { pullKey, rows, STATE_LABEL, tabs, type Member, type Row, type RowState } from './rows.ts';
import './style.css';
import factoryLogo from '../assets/logos/api-factory.png';
import { FeatureHome } from '../help/FeatureHome';

const ISSUE_LABEL = { failed: '실패', check: '확인 필요', skipped: '미검증', broken: '실행 안 됨' };
const ui = (id: string, info: string) => ({ 'data-ui-id': id, 'data-ui-info': info });

let token: Promise<string> | null = null;
async function call<T>(path: string, method = 'GET', body: unknown = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') {
    token ??= call<{ token: string }>('/session').then(s => s.token, e => { token = null; throw e; });
    headers['X-Api-Factory-Token'] = await token;
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch('/api/api-factory' + path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body) });
  // The server makes a new session token on every restart: fetch a fresh one and retry once.
  if (response.status === 403 && method !== 'GET' && !retried) { token = null; return call<T>(path, method, body, true); }
  const value = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(value?.error ?? `HTTP ${response.status}`);
  return value as T;
}

export default function FactoryPage({ active }: { active: boolean }) {
  // 'home' = the API Factory picture (REQ-0022), like the other tabs: shown first, the header brings it back.
  const [view, setView] = useState<'home' | 'queue' | 'logs'>('home');
  const [homeClicks, setHomeClicks] = useState(0);
  // The front of the belt: open pull requests that have not been run at their current commit.
  const [pulls, setPulls] = useState<FactoryIncoming[]>([]);
  const [marks, setMarks] = useState<Record<string, FactoryMark>>({});
  // The chosen repository tab, kept by name while the tab order changes.
  const [tab, setTab] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [commits, setCommits] = useState<Record<string, string[]>>({});
  const [pullError, setPullError] = useState<string | null>(null);
  const [spec, setSpec] = useState<{ id: string; markdown: string } | null>(null);
  const [written, setWritten] = useState<{ id: string; files: { name: string; content: string }[] } | null>(null);
  // Where the current repository's tests run; the database URL is typed here and never shown again.
  const [env, setEnv] = useState<{ repo: string; apiUrl: string; dbSet: boolean; db: string; testApis: string } | null>(null);
  const [status, setStatus] = useState<FactoryStatus | null>(null);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Kept apart from the polling error so a later successful refresh does not hide a failed run.
  const [runError, setRunError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [broken, setBroken] = useState<string[]>([]);
  const working = items.some(i => i.tests?.state === 'writing' || i.tests?.state === 'running');
  // Status and queue load independently: one failing must not blank the other.
  const refresh = useCallback(async () => {
    const [s, q] = await Promise.allSettled([call<FactoryStatus>('/status'), call<{ items: QueueItem[]; broken?: string[]; marks?: Record<string, FactoryMark> }>('/queue')]);
    if (s.status === 'fulfilled') setStatus(s.value);
    if (q.status === 'fulfilled') { setItems(Array.isArray(q.value.items) ? q.value.items : []); setBroken(list(q.value.broken)); setMarks(q.value.marks ?? {}); }
    const failed = [s.status === 'rejected' ? `상태 조회: ${(s.reason as Error).message}` : '', q.status === 'rejected' ? `대기열 조회: ${(q.reason as Error).message}` : ''].filter(Boolean);
    setError(failed.length ? failed.join(' / ') : null);
  }, []);
  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), working ? 3000 : 15000);
    return () => window.clearInterval(timer);
  }, [active, refresh, working]);
  const loadPulls = useCallback(async () => {
    try {
      const found = await call<{ pulls: FactoryIncoming[]; warnings?: string[] }>('/incoming');
      setPulls(found.pulls);
      setPullError(found.warnings?.length ? `일부 토큰으로 읽지 못함: ${found.warnings.join(' / ')}` : null);
    } catch (e) { setPullError(`열린 PR 읽기: ${(e as Error).message}`); }
  }, []);
  // GitHub is asked less often than the local queue.
  useEffect(() => {
    if (!active || !status?.github) return;
    void loadPulls();
    const timer = window.setInterval(() => void loadPulls(), 60000);
    return () => window.clearInterval(timer);
  }, [active, status?.github, loadPulls]);
  // Without a token no pull request is open to us; what was already run or passed stays.
  const belt = rows(status?.github ? pulls : [], items, marks);
  const repositories = tabs(belt);
  const current = tab && repositories.includes(tab) ? tab : repositories[0];
  const shown = belt.filter(r => r.repository === current);
  const stateOf = (r: Row): RowState => busy === r.key ? 'running' : r.state;
  const count = (state: RowState, list = belt) => list.filter(r => stateOf(r) === state).length;
  const chosen = shown.filter(r => r.open && r.state === 'waiting' && picked.includes(r.key));
  const live = (list: Row[]) => list.flatMap(r => r.members.filter(m => !m.passed));
  const mergeable = chosen.length > 1 && live(chosen).length <= 20;
  async function act(key: string, work: () => Promise<unknown>) {
    setBusy(key); setRunError(null);
    try { await work(); } catch (e) { setRunError((e as Error).message); }
    setBusy(null);
    await refresh();
  }
  // A stack (or several chosen ones) is merged and analysed once; a lone pull request is compared with its own target.
  const runRows = (key: string, list: Row[]) => act(key, async () => {
    await call('/pulls/run', 'POST', { repository: list[0]!.repository, numbers: live(list).map(m => m.number), merged: list.length > 1 || list[0]!.members.length > 1 });
    setPicked([]);
  });
  // A waiting row that already has its item (restarted or failed) runs that item again.
  const run = (r: Row) => r.item && (r.item.status === 'queued' || r.item.status === 'failed')
    ? act(r.key, () => call(`/queue/${r.item!.id}/run`, 'POST'))
    : r.item?.tests?.state === 'failed' ? act(r.key, () => call(`/queue/${r.item!.id}/tests`, 'POST')) : runRows(r.key, [r]);
  const mark = (repository: string, m: Member, passed: boolean) => call('/mark', 'POST', { repository, prNumber: m.number, head: m.head, title: m.title, author: m.author, base: m.base, passed });
  const pass = (r: Row) => act(r.key, async () => { for (const m of r.members) if (!m.passed) await mark(r.repository, m, true); });
  async function loadEnv(repo: string) {
    try { const found = await call<{ apiUrl: string; dbSet: boolean; testApis?: string[] }>('/env?repo=' + encodeURIComponent(repo)); setEnv({ repo, ...found, testApis: (found.testApis ?? []).join(', '), db: '' }); }
    catch (e) { setRunError((e as Error).message); }
  }
  useEffect(() => { if (active && current) void loadEnv(current); }, [active, current]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveEnv = () => env && act('env', async () => {
    await call('/env', 'POST', { repository: env.repo, apiUrl: env.apiUrl, testApis: env.testApis.split(',').map(x => x.trim()).filter(Boolean), ...(env.db ? { dbUrl: env.db } : {}) });
    await loadEnv(env.repo);
  });
  const cancel = (id: string) => act('cancel', () => call(`/queue/${id}/cancel`, 'POST'));
  const clearDb = () => env && act('env', async () => { await call('/env', 'POST', { repository: env.repo, apiUrl: env.apiUrl, dbUrl: '' }); await loadEnv(env.repo); });
  async function showTests(id: string) {
    if (written?.id === id) { setWritten(null); return; }
    try { setWritten({ id, ...await call<{ files: { name: string; content: string }[] }>(`/queue/${id}/tests`) }); } catch (e) { setRunError((e as Error).message); }
  }
  const back = (r: Row) => act(r.key, async () => {
    if (r.state === 'pass') for (const m of r.members) await mark(r.repository, m, false);
    else await call(`/queue/${r.item!.id}/reset`, 'POST');
  });
  // Initialise: the server says what would go, the person confirms, then it is removed.
  const clear = (r: Row) => act(r.key, async () => {
    const body = { ids: r.itemIds, keys: r.members.map(m => pullKey(r.repository, m.number)) };
    const found = await call<{ files: string[]; marks: string[]; prs: string[] }>('/clear', 'POST', { ...body, dryRun: true });
    // A merged run is shared: removing it sends the other rows back to waiting too.
    const others = found.prs.filter(p => !body.keys.includes(p)).map(p => p.slice(p.indexOf('#')));
    const shared = others.length ? `\n\n이 실행은 ${others.join(' ')}도 함께 쓴 것입니다. 그 행도 작업 대기로 돌아갑니다.` : '';
    const lines = [...found.files, ...found.marks.map(k => `Pass 표시 ${k}`)];
    if (!window.confirm(`초기화하면 지웁니다:\n${lines.join('\n')}\n\n실행 기록 DB와 받아 둔 클론은 남습니다.${shared}`)) return;
    await call('/clear', 'POST', body);
    setSpec(null);
  });
  async function showCommits(repository: string, number: number) {
    const key = pullKey(repository, number);
    if (commits[key]) return;
    try { const found = (await call<{ commits: string[] }>(`/commits?repo=${encodeURIComponent(repository)}&pr=${number}`)).commits; setCommits(old => ({ ...old, [key]: found })); }
    catch (e) { setRunError((e as Error).message); }
  }
  async function showSpec(id: string) {
    if (spec?.id === id) { setSpec(null); return; }
    try { setSpec({ id, ...await call<{ markdown: string }>(`/queue/${id}/job`) }); } catch (e) { setRunError((e as Error).message); }
  }
  const [level, text] = health(status, error);
  return <div className="af-root" {...ui('api-factory', 'API Factory: 변경 대기열·작동 상태·로그')}>
    <aside className="af-left" {...ui('api-factory.left', 'API Factory 왼쪽 사이드바: 작동 상태·보기')}>
      <header className="af-brand" {...ui('api-factory.left.header', 'API Factory Header')}>
        <button type="button" className="af-home" title="처음 화면(그림)으로" onClick={() => { setView('home'); setHomeClicks(n => n + 1); }} {...ui('api-factory.left.header.home', '아이콘·이름: 처음 화면(그림)으로')}>
          <span className="af-brand-symbol"><FactoryIcon/></span><span className="af-brand-name">API-FACTORY</span></button>
        <SettingsButton tab="api-factory" name="API Factory" uiId="api-factory.left.header.settings"/>
      </header>
      <section className="af-health" data-level={level} {...ui('api-factory.left.health', '공장 작동 여부: 입력 토큰·대상 등록·실패 수')}>
        <p className="af-light"><i aria-hidden="true"/>{text}</p>
        {status && <dl>
          <dt>입력 API</dt><dd>{status.ingest ? '토큰 설정됨' : '미설정'}</dd>
          <dt>대상</dt><dd>{list(status.targets).length ? list(status.targets).join(', ') : '없음'}</dd>
          <dt>기록 DB</dt><dd>{status.recordsDb ? '있음' : '아직 없음'}</dd>
          <dt>마지막 수신</dt><dd>{status.lastReceivedAt ? new Date(status.lastReceivedAt).toLocaleString() : '없음'}</dd>
          {(Object.keys(STATE_LABEL) as RowState[]).map(k => <div key={k} className="af-count"><dt>{STATE_LABEL[k]}</dt><dd>{count(k)}</dd></div>)}
        </dl>}
      </section>
      <nav className="af-nav" aria-label="공장 보기">
        <button type="button" aria-pressed={view === 'queue'} onClick={() => setView('queue')} {...ui('api-factory.left.queue', '변경 대기열 보기')}>대기열</button>
        <button type="button" aria-pressed={view === 'logs'} onClick={() => setView('logs')} {...ui('api-factory.left.logs', 'API Factory 작동 로그 보기')}>로그</button>
      </nav>
    </aside>
    <main className="af-main" {...ui(`api-factory.${view}`, { home: 'API Factory 홈 그림', queue: '변경 대기열(컨베이어 벨트): 열린 PR이 올라오고 실행하면 작업 명세가 됨', logs: '작동 로그(project=api-factory)' }[view])}>
      {error && <p className="af-error" role="alert">{error}</p>}
      {broken.length > 0 && <p className="af-error" role="status">읽지 못한 대기열 파일 {broken.length}개를 건너뜀(작업 폴더 queue/, Settings › API Factory): {broken.join(', ')}</p>}
      {runError && <p className="af-error" role="alert">{runError}</p>}
      {view === 'home' ? <FeatureHome feature="api-factory" reset={homeClicks} onDefault={() => setView('queue')}>{open => <div className="af-home-view"><img className="af-logo" src={factoryLogo} alt="API Factory 홈 그림: 언덕 위의 개" title="눌러서 Help 보기" onClick={open} {...ui('api-factory.main.logo', 'API Factory 홈 그림(눌러서 대기열 보기)')}/></div>}</FeatureHome>
      : view === 'logs' ? <LogViewer initialProject="api-factory" initialSource="api-factory"/> : <>
        {status?.github === false && <p className="af-empty">GitHub 토큰을 넣으면 열린 PR이 여기에 올라옵니다. <button type="button" onClick={() => openSettings('common')}>Settings에서 토큰 등록</button></p>}
        {pullError && <p className="af-error" role="alert">{pullError}</p>}
        {repositories.length > 0 && <div className="af-tabs" role="tablist" aria-label="저장소" {...ui('api-factory.queue.header', '저장소 탭: 최근 PR이 갱신된 저장소부터')}>
          {repositories.map(name => <button key={name} type="button" role="tab" aria-selected={name === current} title={name} onClick={() => { setTab(name); setPicked([]); }}
            data-ui-id="api-factory.queue.tab" data-ui-instance={name}>{name.slice(name.indexOf('/') + 1)}<em>{count('waiting', belt.filter(r => r.repository === name))}</em></button>)}
        </div>}
        {env && env.repo === current && <details className="af-env" {...ui('api-factory.queue.env', '이 저장소의 테스트 실행 환경')}>
          <summary>실행 환경: {env.apiUrl ? `${env.apiUrl}${env.dbSet ? ' · DB 연결' : ''}` : '없음(테스트를 만들기만 함)'}</summary>
          <label>서버 API 주소 <input type="url" value={env.apiUrl} placeholder="https://staging.example.com/api" onChange={e => setEnv({ ...env, apiUrl: e.target.value })}/></label>
          <label>DB 읽기 전용 접속 <input type="password" autoComplete="off" value={env.db} placeholder={env.dbSet ? '************' : 'postgres://reader:…@host:5432/db'} onChange={e => setEnv({ ...env, db: e.target.value })}/></label>
          <label>허용할 시험용 API <input type="text" value={env.testApis} placeholder="POST /demo/autoTransfers/run" onChange={e => setEnv({ ...env, testApis: e.target.value })}/></label>
          <button type="button" disabled={busy !== null} onClick={() => void saveEnv()}>저장</button>
          {env.dbSet && <button type="button" disabled={busy !== null} onClick={() => void clearDb()}>DB 연결 지우기</button>}
          <small>쓰기 권한이 있는 DB 계정은 연결하지 않습니다. 시험용 API는 전용 테스트 서버에서만 적으세요(비우면 쓰지 않음). 서버 주소를 바꾸면 DB 접속과 허용 목록은 지워집니다.</small>
        </details>}
        {status?.github && <div className="af-run">
          <button type="button" onClick={() => { void loadPulls(); void refresh(); }}>새로 고침</button>
          <button type="button" disabled={!mergeable || busy !== null} title="체크한 묶음들을 대상 브랜치에 합쳐 한 번 분석(PR 20개까지)" onClick={() => void runRows('merged', chosen)}>{busy === 'merged' ? '합쳐서 분석 중…' : `합쳐서 실행 (${chosen.length})`}</button>
        </div>}
        {shown.length === 0 ? <p className="af-empty">벨트가 비어 있습니다.</p>
        : <table className="af-queue">
          <thead><tr><th>상태</th><th>저장소</th><th>PR 번호</th><th>Depth</th><th>PR 이름</th><th>변경</th><th>작성자</th><th>시각</th><th>결과</th><th/></tr></thead>
          <tbody>{shown.map(r => {
            const state = stateOf(r), open = !!r.item && spec?.id === r.item.id, showing = !!r.item && written?.id === r.item.id;
            return <Fragment key={r.key}><tr data-status={state} data-ui-id="api-factory.queue.row" data-ui-instance={r.key}>
              <td>{state === 'waiting' && r.open && <input type="checkbox" aria-label={`${r.numbers} 고르기`} checked={picked.includes(r.key)}
                onChange={e => setPicked(old => e.target.checked ? [...old, r.key] : old.filter(k => k !== r.key))}/>} <span className="af-badge">{STATE_LABEL[state]}</span>
                {r.restarts > 0 && <small className="af-restart">재시작 {r.restarts}회</small>}</td>
              <td title={r.repository}>{r.repository}</td>
              <td>{r.numbers}</td>
              <td>{r.depth || '-'}</td>
              <td>{r.title}{r.members.length > 0 && <details><summary>PR {r.members.length}개</summary>
                {r.members.map(m => <div key={m.number} className="af-member" style={{ paddingLeft: (m.depth - 1) * 16 }}>
                  <span>#{m.number} {m.title}{m.parent && <em> ↳ #{m.parent}</em>}{m.passed && <em> · Pass{m.carried ? '(위 PR에 포함될 수 있음)' : ''}</em>}</span>
                  {r.members.length > 1 && (state === 'waiting' || m.passed) && <button type="button" disabled={busy !== null} onClick={() => void act(r.key, () => mark(r.repository, m, !m.passed))}>{m.passed ? 'Pass 취소' : '이 PR만 Pass'}</button>}
                  <details onToggle={e => { e.stopPropagation(); if (e.currentTarget.open) void showCommits(r.repository, m.number); }}><summary>커밋</summary>{commits[pullKey(r.repository, m.number)]?.map(c => <small key={c}>{c}</small>)}</details>
                </div>)}</details>}</td>
              <td><code>{r.change}</code></td>
              <td>{r.author || '-'}</td>
              <td>{new Date(r.time).toLocaleString()}</td>
              <td>{r.result}{r.item?.warnings?.map(w => <small key={w} className="af-warning">경고: {w}</small>)}
                {!!r.item?.tests?.result?.issues?.length && <details><summary>통과하지 않은 {r.item.tests.result.issues.length}건</summary>
                  {r.item.tests.result.issues.map((i, n) => <small key={n}>{ISSUE_LABEL[i.kind]} · {i.file} · {i.name} — {i.reason}</small>)}</details>}
                {r.item?.tests?.state === 'done' && <button type="button" aria-expanded={showing} onClick={() => void showTests(r.item!.id)}>테스트 {showing ? '닫기' : '보기'}</button>}
                {r.item?.status === 'ready' && <button type="button" aria-expanded={open} onClick={() => void showSpec(r.item!.id)}>작업 명세 {open ? '닫기' : '보기'}</button>}</td>
              <td className="af-actions">
                {state === 'running' && r.item?.tests && <button type="button" onClick={() => void cancel(r.item!.id)}>취소</button>}
                {state === 'waiting' && <><button type="button" disabled={busy !== null} onClick={() => void run(r)}>실행</button>
                  {r.open && <button type="button" disabled={busy !== null} onClick={() => void pass(r)}>Pass</button>}</>}
                {(state === 'done' || state === 'pass') && <button type="button" disabled={busy !== null} onClick={() => void back(r)}>대기로</button>}
                {(r.itemIds.length > 0 || state === 'pass') && state !== 'running' && <button type="button" disabled={busy !== null} onClick={() => void clear(r)}>초기화</button>}
              </td>
            </tr>
            {showing && <tr><td colSpan={10}>{written.files.map(f => <details key={f.name} open={f.name.startsWith('tests/') && written.files.length < 4}>
              <summary>{f.name}</summary><button type="button" onClick={() => void navigator.clipboard.writeText(f.content)}>복사</button><pre className="af-spec">{f.content}</pre></details>)}</td></tr>}
            {open && <tr><td colSpan={10}>
              <button type="button" onClick={() => void navigator.clipboard.writeText(spec.markdown)}>명세 복사</button>
              <pre className="af-spec">{spec.markdown}</pre></td></tr>}
            </Fragment>;
          })}</tbody>
        </table>}
      </>}
    </main>
    <div className="af-wip" role="note" {...ui('api-factory.wip', 'API Factory가 아직 작업 중이라는 안내(REQ-0065)')}>
      <p><strong>WIP</strong>복합적인 프로덕트 대상으로 더 많은 표본이 필요한 상황입니다.</p>
    </div>
  </div>;
}
