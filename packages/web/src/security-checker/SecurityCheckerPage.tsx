import { noticeCatalog, type NoticeVerdict } from '@control-tower/shared/notice-catalog.ts';
import { IssueList, Quarantine } from './ScanViews';
import { ScriptScan } from './ScriptScan';
import { ScanConfirm } from './ScanConfirm';
import { AiReviewPanel } from './AiReviewPanel';
import type { AiPreview, ReviewHistory } from '@control-tower/shared/security-checker.ts';
import { FindingIssue } from './FindingIssue';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { productKind } from '@control-tower/shared/product-areas.ts';
import type { Feed, Notice, PullPackages, Report } from '@control-tower/shared/security-checker.ts';
import { SettingsButton } from '../settings/SettingsButton';
import { RightResizer, useRightWidth } from '../rightSidebar';
import { PullPicker, PullReview } from './PullReview';
import { Requirements, useBindings, type Settings } from './Requirements';
import './security-checker.css';
import { LeftToggle } from '../LeftToggle';
import scLogo from '../assets/logos/sc.png';
import { FeatureHome } from '../help/FeatureHome';

type Account = { id: string; login: string };
type List = { repos: string[]; complete: boolean };
const stamp = (value: string) => new Date(value).toLocaleString('ko-KR');
const prefix = '/api/security-checker/';

async function query<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : {});
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(typeof detail?.error === 'string' ? detail.error : 'HTTP ' + response.status);
  }
  return response.json();
}

const VERDICTS: [NoticeVerdict, string][] = [['affected', '영향 있음'], ['clear', '영향 없음'], ['unrelated', '무관'], ['unknown', '미확인']];
const VERDICT = Object.fromEntries(VERDICTS) as Record<NoticeVerdict, string>;

function identifiers(notice: Notice) {
  return notice.cve && notice.cve !== notice.id ? notice.cve + ' · ' + notice.id : notice.id;
}

function Evidence({ account, report, settings, busy }: { account: string; report: Report; settings: Settings; busy: boolean }) {
  const count = report.alertStatus === 'unavailable' ? '—'
    : report.alerts.length + (report.alertStatus === 'partial' ? '건 이상 · 일부 조회' : '건');
  return <>
    <div className="block"><strong>{report.repo}</strong><small>{stamp(report.time)} 점검 · 저장소 전체</small>
      {report.inventory && <small>제품 구성 · {productKind(report.inventory.areas)} · 폴더 이름으로 추정{!report.inventory.complete && ' · 파일 일부만 확인'}</small>}</div>
    {report.assessment ? <Requirements repo={report.repo} assessment={report.assessment} previous={report.previous}
      jobs={report.jobs ?? []} settings={settings} disabled={busy}/> : report.checks.map(check => <div className="block" key={check.name}>
      <div className="line"><strong>{check.name}</strong><b data-state={check.state}>{check.state}</b></div>
      <small>{check.evidence}</small>
    </div>)}
    <h3>미해결 경고 · {count}</h3>
    {report.alerts.map(alert => <div className="block" key={alert.url}><a className="sc-link" href={alert.url} target="_blank" rel="noreferrer">
      <strong>{identifiers(alert)} ↗</strong> · {alert.level}<small>{alert.title}</small>
    </a>
      {alert.alert && <FindingIssue key={account + report.time} account={account} repo={report.repo} source={{ alert: alert.alert }} disabled={busy}/>}
    </div>)}
  </>;
}

const selectionKey = 'security-checker.selection';

function savedSelection(): { account: string; repo: string } | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(selectionKey) ?? 'null');
    if (typeof value?.account === 'string' && typeof value.repo === 'string') return value;
  } catch {
    // Storage can be disabled by browser settings.
  }
  return undefined;
}

export default function SecurityCheckerPage({ active }: { active: boolean }) {
  const [leftClosed, setLeftClosed] = useState(false);
  const [view, setView] = useState<'scan' | 'issues' | 'quarantine'>('scan');
  const [atHome, setAtHome] = useState(true);
  const [homeClicks, setHomeClicks] = useState(0);
  const [repoHistory, setRepoHistory] = useState<ReviewHistory>();
  const [dialog, setDialog] = useState<{ number: number; preview?: AiPreview; previous?: string; error: string }>();
  const [scanning, setScanning] = useState(false);
  const [history, setHistory] = useState<ReviewHistory>();
  const [reports, setReports] = useState<Report[]>([]);
  const width = useRightWidth();
  const [accounts, setAccounts] = useState<Account[]>();
  const [saved] = useState(savedSelection);
  const pending = useRef(saved);
  const [account, setAccount] = useState('');
  const [list, setList] = useState<List>();
  const [pull, setPull] = useState(0);
  const [repo, setRepo] = useState('');
  const settings = useBindings(account, repo);
  const [error, setError] = useState('');
  const [scanError, setScanError] = useState('');
  const [feedRetry, setFeedRetry] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Report>();
  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [offline, setOffline] = useState(false);
  const [source, setSource] = useState('');
  const [filter, setFilter] = useState('');
  const [linked, setLinked] = useState(false);
  const [verdict, setVerdict] = useState<NoticeVerdict | ''>('');
  const [limit, setLimit] = useState(80);

  function target(value: string) {
    generation.current++;
    setPull(0);
    setRepo(value);
    setScanError('');
    setReport(undefined);
    setReports([]);
    setRepoHistory(undefined);
    setBusy(false);
    setHistory(undefined);
    setLinked(false);
    setError('');
  }

  useEffect(() => {
    if (!active) return;
    let live = true;
    const refresh = () => query<Feed[]>(prefix + 'feeds').then(data => {
      if (live) { setFeeds(data); setOffline(false); }
    }).catch(() => { if (live) setOffline(true); });
    void refresh();
    const timer = setInterval(refresh, 900000);
    return () => { live = false; clearInterval(timer); };
  }, [active, feedRetry]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    query<{ tokens: Account[] }>('/api/settings/github-tokens').then(({ tokens }) => {
      if (!live) return;
      setAccounts(tokens);
      if (!tokens.some(t => t.id === account)) {
        target('');
        setList(undefined);
        const restored = !account && tokens.find(t => t.id === pending.current?.account);
        setAccount(restored ? restored.id : tokens[0]?.id ?? '');
      }
    }).catch(() => { if (live) setError('Common 계정 조회 실패'); });
    return () => { live = false; };
  }, [active, retry, account]);

  useEffect(() => {
    if (!account) { setRefreshing(false); return; }
    let live = true;
    query<List>(prefix + 'repositories', { account }).then(data => {
      if (live) {
        setList(data);
        const candidate = pending.current;
        pending.current = undefined;
        if (repo && !data.repos.includes(repo)) target('');
        else if (!repo && candidate?.account === account && data.repos.includes(candidate.repo)) {
          setRepo(candidate.repo);
        }
      }
    }).catch(() => { if (live) setError('저장소 목록 조회 실패'); })
      .finally(() => { if (live) setRefreshing(false); });
    return () => { live = false; };
  }, [account, retry]);

  useEffect(() => {
    if (!list || !account) return;
    try {
      sessionStorage.setItem(selectionKey, JSON.stringify({ account, repo }));
    } catch {
      // Keep the in-memory selection when browser storage is disabled.
    }
  }, [list, account, repo]);

  async function refresh(record: boolean) {
    if (record) setFeedRetry(value => value + 1);
    const current = generation.current;
    setBusy(true);
    setScanError('');
    try {
      const result = await query<Report>(prefix + (record ? 'scan' : 'status'), { account, repo, bindings: settings.bindings });
      if (current !== generation.current) return false;
      setReport(result);
      if (record) setReports(previous => [result, ...previous]);
      return true;
    } catch (cause) {
      if (current === generation.current) setScanError((cause as Error).message);
      return false;
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!account || !repo) return;
    const current = generation.current;
    void refresh(false);
    query<ReviewHistory>(prefix + 'repo-history', { account, repo }).then(result => {
      if (current === generation.current) setRepoHistory(previous => previous ?? result);
    }).catch(() => {
      if (current === generation.current) setError('저장소 검토 이력을 읽지 못했습니다.');
    });
  }, [account, repo]);

  async function prepare(number: number) {
    const pending = { number, error: '' };
    setDialog(pending);
    const target = { account, repo, ...(number ? { number } : {}) };
    try {
      const preview = await query<AiPreview>(prefix + (number ? 'ai-preview' : 'repo-preview'), target);
      const previous = (number ? history : repoHistory)?.ai.find(row => row.prompt === preview.prompt);
      setDialog(current => current === pending ? { ...pending, preview, previous: previous?.time } : current);
    } catch (cause) {
      setDialog(current => current === pending ? { ...pending, error: (cause as Error).message } : current);
    }
  }

  async function start(preview: AiPreview) {
    if (!dialog || scanning) return;
    const number = dialog.number;
    setDialog(undefined);
    setScanning(true);
    setView('scan');
    setError('');
    try {
      if (!await refresh(true)) return;
      const target = { account, repo, head: preview.head };

      if (number) {
        const result = await query<ReviewHistory>(prefix + 'review', { ...target, number, bindings: settings.bindings });
        setHistory(result);
        if (result.head !== preview.head || result.base !== preview.base) throw new Error('PR 커밋이 바뀌었습니다. 다시 확인하세요.');
        setHistory(await query<ReviewHistory>(prefix + 'ai-review', { ...target, number }));
      } else {
        setPull(0);
        setHistory(undefined);
        setRepoHistory(await query<ReviewHistory>(prefix + 'repo-review', target));
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setScanning(false);
    }
  }

  const [packages, setPackages] = useState<{ key: string; data?: PullPackages }>();
  const pullKey = account + ' ' + repo + ' ' + pull;
  useEffect(() => {
    if (!pull || !repo) return;
    let live = true;
    query<PullPackages>(prefix + 'packages', { account, repo, number: pull }).then(data => { if (live) setPackages({ key: pullKey, data }); })
      .catch(() => { if (live) setPackages({ key: pullKey }); });
    return () => { live = false; };
  }, [pullKey, report?.time]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = packages?.key === pullKey ? packages : undefined;
  const inventory = pull ? own?.data?.now : report?.inventory;
  const catalog = useMemo(() => noticeCatalog(feeds.filter(f => !source || source === f.name),
    pull ? own?.data && { alerts: [], alertStatus: 'unavailable', inventory: own.data.now, before: own.data.before } : report), [feeds, source, report, pull, own]);
  const added = catalog.entries.filter(n => n.result.added).length;
  const linkedOnly = linked && catalog.linked !== null;
  const judged = catalog.counts ? verdict : '';
  const rows = useMemo(() => {
    const term = filter.trim().toLowerCase();
    return catalog.entries.filter(n => (!linkedOnly || n.match) && (!judged || n.result.verdict === judged) && [n.id, n.cve, n.title, n.level,
      ...(n.packages ?? []).map(p => p.ecosystem + ' ' + p.name)].join(' ').toLowerCase().includes(term))
      .sort((a, b) => Number(b.result.verdict === 'affected') - Number(a.result.verdict === 'affected') || Number(b.match) - Number(a.match) || b.date.localeCompare(a.date));
  }, [catalog, filter, linkedOnly, judged]);

  const views = { scan: '보안 점검', issues: '보안 이슈 관리', quarantine: '검역소' } as const;
  const locked = busy || refreshing || scanning;
  const panel = { account, repo, number: pull, history: pull ? history : repoHistory, reports, disabled: locked };
  const issues = { ...panel, reports: report ? [report] : [] };
  const names = new Map<string, number>();
  for (const full of list?.repos ?? []) {
    const name = full.split('/')[1]!;
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return <div data-ui-id="security-checker" data-ui-info="Security-checker 점검 화면" className="sc-root" data-left={leftClosed ? 'closed' : undefined} style={{ '--ct-right': width + 'px' } as CSSProperties}>
    <aside className={leftClosed ? 'sc-left ct-left-closed' : 'sc-left'} data-ui-id="security-checker.left" data-ui-info="왼쪽 사이드바 · 점검 대상과 공지 출처">
      <header className="brand-header ct-left-head" data-ui-id="security-checker.left.header" data-ui-info="Security-checker 이름과 설정">
        <button type="button" className="sc-home" title="처음 화면(그림)으로" onClick={() => { setAtHome(true); setHomeClicks(n => n + 1); }} data-ui-id="security-checker.left.header.home" data-ui-info="아이콘·이름: 처음 화면(그림)으로">
          <span className="sc-monitor" aria-hidden="true"><span/></span>
          <span className="sc-name">SECURITY-CHECKER</span>
        </button>
        <SettingsButton tab="sc" name="SC" uiId="security-checker.left.header.settings"/>
        <LeftToggle id="security-checker.left.header.collapse" collapsed={leftClosed} onToggle={() => setLeftClosed(!leftClosed)}/>
      </header>
      <div className="scroll">
        <div className="block" data-ui-id="security-checker.left.target" data-ui-info="계정과 저장소, PR 선택">
          <label>Common 계정<select disabled={locked || !accounts?.length} value={account} onChange={e => {
            target(''); setList(undefined); setAccount(e.target.value);
          }}>
            {!accounts?.length && <option value="">{accounts ? 'Common에서 토큰 등록' : '계정 조회 중…'}</option>}
            {accounts?.map((t, i) => <option key={t.id} value={t.id}>{i + 1} · {t.login}</option>)}
          </select></label>
          <button className="reload" disabled={locked} onClick={() => {
            setError('');
            setRefreshing(true);
            setRetry(value => value + 1);
          }}>{refreshing ? '갱신 중…' : '계정·저장소 갱신'}</button>
          <label>점검 대상<select disabled={locked || !list?.repos.length} title={repo} value={repo} onChange={e => { setAtHome(false); target(e.target.value); }}>
            <option value="">{!account ? '계정 필요' : !list ? (error ? '목록 확인 필요' : '목록 조회 중…') : '저장소 선택 · ' + list.repos.length}</option>
            {list?.repos.map(r => <option key={r} value={r} title={r}>
              {names.get(r.split('/')[1]!) === 1 ? r.split('/')[1] : r}
            </option>)}
          </select></label>
          {list && !list.complete && <small>저장소 일부만 조회됨</small>}
          {repo && list && <PullPicker key={'pull:' + account + ':' + repo} account={account} repo={repo} number={pull} refresh={() => void refresh(true)} disabled={locked}
            onChange={value => { setAtHome(false); setPull(value); setHistory(undefined); setLinked(false); }}/>}
          <ScriptScan key={'script:' + account + ':' + repo} account={account} repo={repo} disabled={locked} />
          <div className="sc-actions">
            <button className="scan" data-ui-id="security-checker.left.scan" data-ui-info="기본 브랜치 전체 코드 검토"
              disabled={locked || !repo} onClick={() => void prepare(0)}>Repo 보안 스캔</button>
            <button className="scan" data-ui-id="security-checker.left.pr-scan" data-ui-info="선택한 PR의 변경분 검토"
              disabled={locked || !pull || !history} onClick={() => void prepare(pull)}>선택 PR 스캔</button>
          </div>
          {scanning && <small role="status">{busy ? '보안 현황 갱신 중…' : 'Claude 검토 중…'}</small>}
          {pull > 0 && scanError && <p role="alert">{scanError}</p>}
          {error && <p role="alert">{error}</p>}
        </div>
        <h3 data-ui-id="security-checker.left.sources" data-ui-info="공지 출처와 갱신">공개 공지 <button onClick={() => setFeedRetry(value => value + 1)}>다시 조회</button></h3>
        <button className="block" aria-pressed={!source} onClick={() => setSource('')}>전체 출처</button>
        {feeds.map(f => <button key={f.name} className="block" aria-pressed={source === f.name} onClick={() => setSource(f.name)}>
          <span className="line"><strong>{f.name}</strong>{f.notices.length.toLocaleString()}</span>
          <small>{(offline || f.stale) && '갱신 실패 · '}{f.updated ? '수신 ' + stamp(f.updated) : '자료 없음'}</small>
          {f.nextRefresh && <small>갱신 가능 {stamp(f.nextRefresh)}</small>}
        </button>)}
        <div className="block"><small>15분 마다 자동 갱신</small></div>
      </div>
    </aside>
    <main className="catalog" data-ui-id="security-checker.main" data-ui-info="보안 점검과 이슈 관리, 검역소">
      <header className="sc-navigation" data-ui-id="security-checker.main.header" data-ui-info="보안 화면 전환">
        {(Object.keys(views) as (keyof typeof views)[]).map(key => <button key={key} type="button"
          data-ui-id={'security-checker.main.header.' + key} data-ui-info={views[key]}
          aria-pressed={!atHome && view === key} onClick={() => { setAtHome(false); setView(key); }}>{views[key]}</button>)}
      </header>
      {atHome ? <FeatureHome feature="sc" reset={homeClicks} onDefault={() => { setAtHome(false); setView('scan'); }}>{open => <div className="sc-home-view"><img className="sc-logo" src={scLogo} alt="SC 홈 그림: 안개 낀 다리와 해" title="눌러서 Help 보기" onClick={open} data-ui-id="security-checker.main.logo" data-ui-info="SC 홈 그림: 누르면 Help"/></div>}</FeatureHome>
      : view === 'issues' ? <IssueList {...issues}/> : view === 'quarantine' ? <Quarantine {...panel}/> : <>
        <h3 data-ui-id="security-checker.main.catalog.header" data-ui-info="공지 목록과 경고 연결 필터">{source || '전체'} 공지 · {rows.length.toLocaleString()}건 표시
          <button disabled={catalog.linked === null} aria-pressed={linkedOnly} onClick={() => setLinked(!linkedOnly)}>경고 연결만</button>
        </h3>
        <div className="block" aria-live="polite">
          {feeds.some(f => (!source || f.name === source) && f.updated) ? <>
            <strong>수집 {catalog.entries.length.toLocaleString()}건 · 고유 CVE {catalog.uniqueCves.toLocaleString()}개</strong>
            {(offline || catalog.incomplete) && <small>갱신 실패 · 마지막으로 받은 자료만 표시합니다.</small>}
            {catalog.counts && inventory ? <>
              <div className="sc-counts" role="group" aria-label="설치 버전 대조 결과">
                {VERDICTS.map(([key, name]) => <button key={key} aria-pressed={judged === key} onClick={() => setVerdict(judged === key ? '' : key)}>{name} {catalog.counts![key].toLocaleString()}</button>)}
              </div>
              {pull > 0 && <small>영향 있음 중 이번 PR에서 생긴 것 {added} · 이전부터 있던 것 {catalog.counts.affected - added}</small>}
              <small>{repo}{pull > 0 && ' #' + pull} · 커밋 {inventory.commit.slice(0, 10)} · {inventory.lockfile ? 'npm 패키지 ' + Object.keys(inventory.packages).length.toLocaleString() + '종' : 'npm 잠금 파일을 읽지 못함'}과 대조</small>
              {catalog.counts.unknown > 0 && <small>미확인은 공지에 패키지 정보가 없거나 버전을 비교할 수 없는 경우입니다. 안전하다는 뜻이 아닙니다.</small>}
            </> : <small>영향 버전 정보 포함 {catalog.withRange.toLocaleString()}건 · {pull ? own ? 'PR의 파일을 읽지 못해 설치 버전 대조 불가' : 'PR의 설치 버전을 읽는 중…' : report ? '저장소 파일을 읽지 못해 설치 버전 대조 불가' : '스캔하면 설치 버전과 대조합니다'}</small>}
            <small>{pull ? 'PR 검토에서는 저장소 경고를 연결하지 않습니다.' : !report ? '저장소 스캔 전' :
              catalog.linked === null ? '경고 조회 불가' :
                '경고 ID 연결 ' + catalog.linked.toLocaleString() + '건' + (report.alertStatus === 'partial' ? ' · 일부 경고만 조회됨' : '')}</small>
          </> : <small>{feeds.length || offline ? '수집 자료 없음 · 집계 불가' : '공지 수집 중…'}</small>}
        </div>
        <div className="block"><input type="search" aria-label="공지 검색" placeholder="CVE, GHSA, 패키지명 검색" value={filter} onChange={e => setFilter(e.target.value)}/></div>
        <div data-ui-id="security-checker.main.catalog" data-ui-info="보안 공지 목록" className="scroll" key={source + filter + linked + judged}>
          {offline && <p role="alert">공지 서버 연결 실패</p>}
          {!rows.length && feeds.some(f => (!source || f.name === source) && f.updated) && <p>표시할 공지가 없습니다.</p>}
          {rows.slice(0, limit).map(n => <a className="block" key={n.source + n.id} href={n.url} target="_blank" rel="noreferrer">
            <div className="line"><strong>{identifiers(n)} ↗</strong>{n.match && <b data-state="조치 필요">경고 연결</b>}{catalog.counts && <b data-state={n.result.verdict === 'affected' ? '조치 필요' : undefined}>{VERDICT[n.result.verdict]}{n.result.added !== undefined && (n.result.added ? ' · 이번 PR' : ' · 기존')}</b>}<span>{n.source} · {n.date.slice(0, 10)}</span></div>
            <small>{n.level} · {n.title}</small>
            {catalog.counts && <small>대조 · {n.result.reason}</small>}
            {n.packages?.map((p, index) => <small key={index}>{p.ecosystem} · {p.name} · {p.range ?? '영향 버전 미확인'}</small>)}
          </a>)}
          {rows.length > limit && <button className="block" onClick={() => setLimit(limit + 80)}>80건 더 보기</button>}
        </div>
      </>}
    </main>
    <aside className="results" data-ui-id="security-checker.right" data-ui-info="오른쪽 사이드바 · 저장소 점검과 PR 검토">
      <RightResizer id="security-checker.right.resize"/>
      <header data-ui-id="security-checker.right.header" data-ui-info="점검 결과 헤더">
        <h3>{pull ? 'PR 검토 · #' + pull : '저장소 보안 점검'}</h3>
      </header>
      {pull ? <>
        <PullReview key={account + repo + pull} account={account} repo={repo} number={pull} settings={settings} onHistory={setHistory} data={history} scanning={scanning}/>
      </> : <>

      <div className="scroll" aria-live="polite" key={busy ? "scanning" : "result"}>
        {repoHistory && <AiReviewPanel account={account} number={0} repo={repo} data={repoHistory}
          busy={scanning ? 'ai-review' : ''} stale={false} run={async () => {}}/>}
        {scanError && <p role="alert">보안 현황 조회 실패 · {scanError}</p>}
        {busy && <p>GitHub 설정과 경고 조회 중…</p>}
        {report && (busy || scanError) && <h3>마지막 성공 결과</h3>}
        {report && <Evidence account={account} report={report} settings={settings} busy={busy}/>}
        {!report && !busy && !scanError && <p>왼쪽에서 저장소를 선택하세요.</p>}
        <div className="block"><small>GitHub 설정, 기존 검사 결과와 Dependabot 경고 기준입니다. CVE 또는 GHSA가 같은 공지를 연결하며, 일치 항목이 없어도 안전을 보장하지 않습니다.</small></div>
      </div>
      </>}
    </aside>
    {dialog && <ScanConfirm repo={repo} {...dialog} close={() => setDialog(undefined)} confirm={start}/>}
  </div>;
}
