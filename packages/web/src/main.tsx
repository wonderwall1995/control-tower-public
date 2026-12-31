import { StrictMode, Suspense, lazy, useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { useProjectConnection } from './useProjectConnection';
import StatusSignals, { SIGNAL_TITLE, SignalDetail, type Signal } from './StatusSignals';
import TcPage from './tc/TcPage';
import SafeRoomPage from './safe-room/SafeRoomPage';
import FactoryPage from './api-factory/FactoryPage';
import { DoorIcon, FactoryIcon, StethoscopeIcon } from './icons';
import DoctorPanel from './doctor/DoctorPanel';
import SettingsPanel, { OPEN_SETTINGS } from './settings/SettingsPanel';
import SidebarPanel from './SidebarPanel';
import { OPEN_CONTEXT, OPEN_KEY_TAGGING, type ContextRequest } from './keyTagging';
import './theme.css';
import './style.css';
import { AppToaster } from './toast';
import { ThemeToggle } from './theme';
import ctLogo from './assets/logos/ct.png';
import { FeatureHome } from './help/FeatureHome';
import './fonts.css';

// Key-tagger is a large app of its own (REQ-0018): loaded only when its page is first opened.
const KeyTaggerPage = lazy(() => import('./key-tagger/KeyTaggerPage'));
// RD (rusty-design editor, REQ-0021): loaded only when its page is first opened, like Key-tagger.
const RdPage = lazy(() => import('./rd/RdPage'));
// GT, Git-tracker (REQ-0024): GitHub pull requests and the BTS board, loaded on first open.
const BluePrintPage = lazy(() => import('./blue-print/BluePrintPage'));
const SecurityCheckerPage = lazy(() => import('./security-checker/SecurityCheckerPage'));
const GitTrackerPage = lazy(() => import('./git-tracker/GitTrackerPage'));
// Settings › KT: KT's own DB slot and Hermes windows, part of the KT bundle (REQ-0027).
const ContextModal = lazy(() => import('./key-tagger/ContextModal'));
const KtSettings = lazy(() => import('./key-tagger/KtSettings'));
const HermesConnect = lazy(() => import('./key-tagger/HermesConnect'));
const DatabaseConnect = lazy(() => import('./key-tagger/DatabaseConnect'));
// Grafana (REQ-0050): the Grafana server in a frame, shown in page.overview.
import GrafanaPage from './grafana/GrafanaPage';
const DevInspector = import.meta.env.DEV ? lazy(() => import('./Inspector')) : null;
const ui = (id: string, info: string) => ({ 'data-ui-id': id, 'data-ui-info': info });

type Page = 'overview' | 'tc' | 'safe-room' | 'api-factory' | 'key-tagger' | 'rd' | 'git-tracker' | 'blue-print' | 'security-checker';
const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(base + '/');
const pageOf = (pathname: string): Page => under(pathname, '/tc') ? 'tc' : under(pathname, '/safe-room') ? 'safe-room' : under(pathname, '/api-factory') ? 'api-factory' : under(pathname, '/key-tagger') ? 'key-tagger' : under(pathname, '/rd') ? 'rd' : under(pathname, '/git-tracker') ? 'git-tracker' : under(pathname, '/blue-print') ? 'blue-print' : under(pathname, '/security-checker') ? 'security-checker' : 'overview';
const pathOf: Record<Page, string> = { overview: '/', tc: '/tc', 'safe-room': '/safe-room', 'api-factory': '/api-factory', 'key-tagger': '/key-tagger', rd: '/rd', 'git-tracker': '/git-tracker', 'blue-print': '/blue-print', 'security-checker': '/security-checker' };
// What page.overview shows instead of the home picture: a sidebar menu's content (these were modals before).
// Account (REQ-0095): one view with three tabs; the sidebar buttons open it on their tab. The tabs have no features yet.
const ACCOUNT_TABS = [['accounts', 'Accounts'], ['data-export', 'Data Export'], ['data-import', 'Data Import']] as const;
type AccountTab = (typeof ACCOUNT_TABS)[number][0];
const accountTab = (panel: Panel) => ACCOUNT_TABS.find(([id]) => id === panel);
type Panel = Signal | 'settings' | 'doctor' | 'grafana' | AccountTab;
const PANEL_TITLE: Record<Panel, string> = { ...SIGNAL_TITLE, settings: 'Settings', doctor: 'Doctor', grafana: 'Grafana', accounts: 'Account', 'data-export': 'Account', 'data-import': 'Account' };

/** page.overview with a menu's content. `modal`: the same thing as a window over a feature page. */
function OverviewPanel({ panel, onClose, modal, children }: { panel: Panel; onClose: () => void; modal?: boolean; children: ReactNode }) {
  return <section className="overview-page overview-panel signal-dialog log-dialog" aria-labelledby="overview-panel-title" {...(modal ? { role: 'dialog', 'aria-modal': true } : {})}
    {...ui('page.overview', `Overview 페이지: 사이드바 메뉴 ${PANEL_TITLE[panel]} 표시`)}>
    <header className="dialog-head">
      <h2 id="overview-panel-title">{PANEL_TITLE[panel]}</h2>
      <button type="button" className="dialog-close" aria-label="닫기" autoFocus={modal} onClick={onClose} {...ui('page.overview.close', modal ? '닫고 기능 화면으로' : '닫고 CT 홈 그림으로')}>×</button>
    </header>
    <div className="dialog-body" {...ui('page.overview.body', '메뉴 내용 스크롤 영역')}>{children}</div>
  </section>;
}

function AccountPanel({ tab: [current, title], choose }: { tab: (typeof ACCOUNT_TABS)[number]; choose: (tab: AccountTab) => void }) {
  return <div {...ui('account', 'Account: Accounts·Data Export·Data Import')}>
    <nav className="settings-tabs" aria-label="Account 구역" {...ui('account.header', 'Account 탭')}>
      {ACCOUNT_TABS.map(([id, label]) => <button key={id} type="button" aria-pressed={id === current} onClick={() => choose(id)} {...ui('account.header.' + id, label + ' 탭')}>{label}</button>)}
    </nav>
    <p>{title} 기능은 아직 준비 중입니다.</p>
  </div>;
}

/** Settings over a feature page (DEC-0006 modal rule: pressed and released outside, X, or Esc closes). */
function SettingsModal({ onClose }: { onClose: () => void }) {
  const pressed = useRef(false), box = useRef<HTMLDivElement>(null);
  // Focus goes back to the button that opened it.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => opener?.focus(), [opener]);
  useEffect(() => {
    // A window opened from inside (KT's DB and Hermes windows) handles its own Esc first.
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !box.current?.querySelector('.settings-kt-windows > *')) onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return <div ref={box} className="overview-modal" onMouseDown={e => { pressed.current = e.target === e.currentTarget; }} onMouseUp={e => { if (pressed.current && e.target === e.currentTarget) onClose(); pressed.current = false; }}
    {...ui('page.overview.modal', '기능 화면 위에 띄운 page.overview의 Settings')}>
    <OverviewPanel panel="settings" modal onClose={onClose}><SettingsPanel kt={KtSettings} hermes={HermesConnect} database={DatabaseConnect}/></OverviewPanel>
  </div>;
}

function App() {
  const connection = useProjectConnection();
  const [page, setPage] = useState<Page>(() => pageOf(location.pathname));
  const [tcOpened, setTcOpened] = useState(page === 'tc');
  const [roomOpened, setRoomOpened] = useState(page === 'safe-room');
  const [factoryOpened, setFactoryOpened] = useState(page === 'api-factory');
  const [ktOpened, setKtOpened] = useState(page === 'key-tagger');
  const [rdOpened, setRdOpened] = useState(page === 'rd');
  const [bpOpened, setBpOpened] = useState(page === 'blue-print');
  const [scOpened, setScOpened] = useState(page === 'security-checker');
  const [gitTrackerOpened, setGitTrackerOpened] = useState(page === 'git-tracker');
  const [collapsed, setCollapsed] = useState(false);
  const [homeClicks, setHomeClicks] = useState(0);
  const [panel, setPanel] = useState<Panel | null>(null);
  useEffect(() => {
    const sync = () => setPage(pageOf(location.pathname));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  // openSettings() lands here: in CT, Settings in page.overview; on a feature page, the same as a window over it.
  const [settingsOver, setSettingsOver] = useState(false);
  const closeSettings = useCallback(() => setSettingsOver(false), []);
  useEffect(() => setSettingsOver(false), [page]);
  useEffect(() => {
    const open = () => { if (page === 'overview') show('settings'); else setSettingsOver(true); };
    window.addEventListener(OPEN_SETTINGS, open);
    return () => window.removeEventListener(OPEN_SETTINGS, open);
  });
  // A count, not a flag: it survives the lazy load of KT and reopens the window each time it is asked.
  const [tagging, setTagging] = useState(0);
  useEffect(() => {
    // The window opens over the current page; KT is mounted hidden to own its data.
    const open = () => { setKtOpened(true); setTagging(n => n + 1); };
    window.addEventListener(OPEN_KEY_TAGGING, open);
    return () => window.removeEventListener(OPEN_KEY_TAGGING, open);
  }, []);
  const [context, setContext] = useState<ContextRequest | null>(null);
  const closeContext = useCallback(() => setContext(null), []);
  useEffect(() => setContext(null), [page]);
  useEffect(() => {
    const open = (event: Event) => setContext((event as CustomEvent<ContextRequest>).detail);
    window.addEventListener(OPEN_CONTEXT, open);
    return () => window.removeEventListener(OPEN_CONTEXT, open);
  }, []);
  function show(next: Panel) {
    if (location.pathname !== '/') history.pushState(null, '', '/');
    setPage('overview');
    setPanel(next);
  }
  useEffect(() => { if (page === 'tc') setTcOpened(true); if (page === 'safe-room') setRoomOpened(true); if (page === 'api-factory') setFactoryOpened(true); if (page === 'key-tagger') setKtOpened(true); if (page === 'rd') setRdOpened(true); if (page === 'git-tracker') setGitTrackerOpened(true); if (page === 'blue-print') setBpOpened(true); if (page === 'security-checker') setScOpened(true); }, [page]);
  function go(event: MouseEvent<HTMLAnchorElement>, next: Page) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (next !== page) history.pushState(null, '', pathOf[next]);
    setPage(next);
    if (next === 'overview') setPanel(null);
  }
  return <div className="shell" data-page={page} data-sidebar={collapsed ? 'collapsed' : undefined} {...ui('app.shell', 'Control Tower 전체 화면')}>
    <header className="overview-header" inert={settingsOver} {...ui('overview.header', '페이지 이동 Header·사이드바 위까지 전체 폭')}>
      <nav aria-label="페이지"><a className="nav-ct" href="/" aria-current={page === 'overview' ? 'page' : undefined} onClick={event => go(event, 'overview')} {...ui('overview.header.ct', 'Control Tower 메인 화면으로 이동')}>CT</a><a href="/tc" aria-current={page === 'tc' ? 'page' : undefined} onClick={event => go(event, 'tc')} {...ui('overview.header.tc', 'TC 페이지로 이동')}>TC</a><a href="/key-tagger" aria-current={page === 'key-tagger' ? 'page' : undefined} onClick={event => go(event, 'key-tagger')} {...ui('overview.header.kt', 'KT(Key-tagger) 페이지로 이동')}>KT</a><a href="/rd" aria-current={page === 'rd' ? 'page' : undefined} onClick={event => go(event, 'rd')} {...ui('overview.header.rd', 'RD(Rusty-design) 페이지로 이동')}>RD</a><a href="/git-tracker" aria-current={page === 'git-tracker' ? 'page' : undefined} onClick={event => go(event, 'git-tracker')} {...ui('overview.header.gt', 'GT(Git-tracker: GitHub PR 감시·BTS) 페이지로 이동')}>GT</a><a href="/blue-print" aria-current={page === 'blue-print' ? 'page' : undefined} onClick={event => go(event, 'blue-print')} {...ui('overview.header.bp', 'BP(Blue-Print) 청사진으로 이동')}>BP</a><a href="/security-checker" aria-current={page === 'security-checker' ? 'page' : undefined} onClick={event => go(event, 'security-checker')} {...ui('overview.header.sc', 'SC(Security-checker) 보안 점검으로 이동')}>SC</a></nav>
      <a className="nav-doctor" href="/" aria-label="Doctor" title="Doctor: CT·기능 연결 상태 진단" aria-current={page === 'overview' && panel === 'doctor' ? 'page' : undefined} onClick={event => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); show('doctor'); }} {...ui('overview.header.doctor', 'Doctor를 page.overview에 여는 청진기 아이콘(API Factory 왼쪽, REQ-0028)')}><StethoscopeIcon/></a>
      <a className="nav-factory" href="/api-factory" aria-label="API Factory" title="API Factory: 변경 대기열·작동 상태·로그" aria-current={page === 'api-factory' ? 'page' : undefined} onClick={event => go(event, 'api-factory')} {...ui('overview.header.api-factory', 'API Factory로 이동하는 공장 아이콘(Safe-room 문 왼쪽)')}><FactoryIcon/></a>
      <a className="nav-door" href="/safe-room" aria-label="Safe-room" title="Safe-room: control-tower 문서 보조 프로젝트" aria-current={page === 'safe-room' ? 'page' : undefined} onClick={event => go(event, 'safe-room')} {...ui('overview.header.safe-room', 'Safe-room(문서 보조 프로젝트)으로 이동하는 문 아이콘')}><DoorIcon/></a>
      <ThemeToggle/>
    </header>
    <aside className="sidebar" inert={settingsOver} {...ui('sidebar', '사이드바')}>
      <div className="sidebar-body" {...ui('sidebar.body', '공작새 깃털 패턴이 있는 사이드바 영역')}>
      <header className="sidebar-header" {...ui('sidebar.header', 'sidebar.body 맨 위 브랜드 Header')}>
      <a className="brand" href="/" aria-label="Control-Tower 처음 화면" title="처음 화면(그림)으로" onClick={event => { go(event, 'overview'); setHomeClicks(n => n + 1); }} {...ui('sidebar.brand', '아이콘·이름: 처음 화면(그림)으로')}>
        <span className="brand-symbol" aria-hidden="true" {...ui('sidebar.brand.icon', '라디오 송신탑 브랜드 아이콘')}>
          <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false">
            <circle cx="16" cy="9" r="1.7" fill="currentColor" stroke="none"/>
            <path d="M12 5a5.7 5.7 0 0 0 0 8M20 5a5.7 5.7 0 0 1 0 8M8.5 2a10 10 0 0 0 0 14M23.5 2a10 10 0 0 1 0 14M16 12l-6 17m6-17 6 17M12.8 21h6.4M11 27l8-6M13 21l8 6M8 29h16"/>
          </svg>
        </span>
        <span className="brand-name" {...ui('sidebar.brand.name', '브랜드 이름')}>CONTROL-TOWER</span>
      </a>
      <button type="button" className="sidebar-toggle" aria-label={collapsed ? '사이드바 펼치기' : '사이드바 접기'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)} {...ui('sidebar.toggle', '사이드바 접기·펼치기 버튼')}>
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M7.5 3 4.5 6l3 3"/></svg>
      </button>
      </header>
      <div {...ui('sidebar.top', '브랜드 Header 바로 아래 영역(Settings·Grafana)')}>
        <SidebarPanel id="sidebar.settings-group" title="Settings">
          <button type="button" className="sidebar-button status-button" onClick={() => show('settings')} {...ui('sidebar.settings.open', 'control-tower 공통 설정을 page.overview에 표시(PR 등, REQ-0024)')}>Settings</button>
        </SidebarPanel>
        <SidebarPanel id="sidebar.grafana-group" title="Grafana">
          <button type="button" className="sidebar-button status-button" onClick={() => show('grafana')} {...ui('sidebar.grafana.open', 'Grafana를 page.overview에 표시(REQ-0050)')}>Grafana</button>
        </SidebarPanel>
        <SidebarPanel id="sidebar.account-group" title="Account">
          {ACCOUNT_TABS.map(([id, label]) => <button key={id} type="button" className="sidebar-button status-button" onClick={() => show(id)} {...ui('sidebar.account.' + id, 'Account의 ' + label + ' 탭을 page.overview에 표시')}>{label}</button>)}
        </SidebarPanel>
      </div>
      <div className="sidebar-bottom" {...ui('sidebar.bottom', '사이드바 맨 아래 영역(Status·Logs·Runs)')}>
        <StatusSignals connection={connection} onOpen={show}/>
      </div>
      </div>
    </aside>
    {DevInspector && <Suspense fallback={null}><div className="inspector-dock"><DevInspector/></div></Suspense>}
    <main className="overview" inert={settingsOver} aria-busy={connection.loading} {...ui('overview', '페이지를 담는 Overview 영역')}>
      {/* TC stays mounted after the first visit: its app keeps state and binds to this DOM once. */}
      {roomOpened && <section className="overview-page" hidden={page !== 'safe-room'} aria-label="Safe-room" {...ui('page.safe-room', 'Safe-room 문서 보조 프로젝트 페이지')}><SafeRoomPage active={page === 'safe-room' && !settingsOver}/></section>}
      {factoryOpened && <section className="overview-page" hidden={page !== 'api-factory'} aria-label="API Factory" {...ui('page.api-factory', 'API Factory 페이지')}><FactoryPage active={page === 'api-factory' && !settingsOver}/></section>}
      {ktOpened && <section className="overview-page" hidden={page !== 'key-tagger'} aria-label="Key-tagger" {...ui('page.key-tagger', 'Key-tagger(dbviewer-tagger 이식) 페이지')}><Suspense fallback={null}><KeyTaggerPage tagging={tagging}/></Suspense></section>}
      {bpOpened && <section hidden={page !== 'blue-print'} className="overview-page" aria-label="Blue-Print" {...ui('page.blue-print', 'Blue-Print 청사진')}><Suspense fallback={null}><BluePrintPage/></Suspense></section>}
      {scOpened && <section hidden={page !== 'security-checker'} className="overview-page" aria-label="Security-checker" {...ui('page.security-checker', 'Security-checker 보안 점검')}><Suspense fallback={null}><SecurityCheckerPage active={page === 'security-checker' && !settingsOver}/></Suspense></section>}
      {gitTrackerOpened && <section className="overview-page" hidden={page !== 'git-tracker'} aria-label="Git-tracker" {...ui('page.git-tracker', 'GT(Git-tracker: GitHub PR 감시·보관, BTS 보드) 페이지')}><Suspense fallback={null}><GitTrackerPage active={page === 'git-tracker' && !settingsOver}/></Suspense></section>}
      {rdOpened && <section className="overview-page" hidden={page !== 'rd'} aria-label="Rusty-design" {...ui('page.rd', 'RD(rusty-design 편집기·디자인 QA 이식) 페이지')}><Suspense fallback={null}><RdPage/></Suspense></section>}
      {tcOpened && <section className="overview-page" hidden={page !== 'tc'} aria-label="TC" {...ui('page.tc', 'TC 작업대 페이지')}><TcPage/></section>}
      {page === 'overview' && (panel === 'grafana' ? <GrafanaPage/> : panel === 'doctor' ? <DoctorPanel onClose={() => setPanel(null)}/> : panel
        ? <OverviewPanel panel={panel} onClose={() => setPanel(null)}>{panel === 'settings' ? <SettingsPanel kt={KtSettings} hermes={HermesConnect} database={DatabaseConnect}/> : accountTab(panel) ? <AccountPanel tab={accountTab(panel)!} choose={setPanel}/> : <SignalDetail key={panel} signal={panel as Signal} connection={connection}/>}</OverviewPanel>
        : <section className="overview-page home-page" aria-label="Overview" {...ui('page.overview', 'Overview 페이지: 사이드바 메뉴를 고르지 않았을 때 CT 홈 그림')}><FeatureHome feature="ct" reset={homeClicks} onDefault={() => show('grafana')}>{open => <button type="button" className="home-open" title="눌러서 Help 보기" onClick={open} {...ui('page.overview.logo', 'CT 홈 그림: 누르면 Help(Help를 끄면 Grafana)')}><img className="home-logo" src={ctLogo} alt="Control Tower 홈 그림: 바위를 밀어 올리는 사람"/></button>}</FeatureHome></section>)}
    </main>
    {settingsOver && <SettingsModal onClose={closeSettings}/>}
    {context && <Suspense fallback={null}><ContextModal request={context} onClose={closeContext}/></Suspense>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App/><AppToaster/></StrictMode>);
