import { useState, useRef, useMemo, useEffect } from 'react';
import { ChevronRight, Folder, FolderOpen, FileCode2, Layers, Search, X, GitBranch } from 'lucide-react';
import { SettingsButton } from '../settings/SettingsButton';
import logo from '../assets/logos/bp.png';
import { SourceViewer } from './SourceViewer';
import type { Comment } from './document';
import { useExplorer } from './explorer';
import { FilterMenu } from './FilterMenu';
import { recordActivity } from './activity';
import { WorkbenchPicker, type Workbench } from './Workbench';
import { FeatureHome } from '../help/FeatureHome';
import { copyLabel, workbench, ref, requestedFile } from '../workbench/api';
import { useRightWidth } from '../rightSidebar';
import { AssemblyPanel } from './AssemblyPanel';
import { useBoard } from './useBoard';
import { IsoView } from './IsoView';
import { Tabs } from './Tabs';
import { useCodeStyle } from './codeStyle';
import { toast } from '../toast';
import { Notes, type FileRef } from './Notes';
import './style.css';
import { LeftToggle } from '../LeftToggle';

type Directory = { folders: Map<string, Directory>; files: string[] };
const directory = (): Directory => ({ folders: new Map(), files: [] });
function buildTree(paths: string[]) {
  const root = directory();
  for (const path of paths) {
    let node = root;
    const parts = path.split('/');
    for (const name of parts.slice(0, -1)) {
      if (!node.folders.has(name)) node.folders.set(name, directory());
      node = node.folders.get(name)!;
    }
    node.files.push(path);
  }
  return root;
}
type TreeProps = {
  node: Directory;
  space: Workbench;
  active?: FileRef;
  open: (file: FileRef) => void;
  explorer: ReturnType<typeof useExplorer>;
  prefix: string;
};
function Tree({ node, space, active, open, explorer, prefix }: TreeProps) {
  return (
    <div className="bp-children">
      {Array.from(node.folders, ([name, child]) => (
        <details key={name} open={explorer.folders.includes(prefix + name)}>
          <summary onClick={(event) => {
            event.preventDefault();
            explorer.toggle(prefix + name);
          }}>
            <ChevronRight className="bp-arrow" />
            <Folder className="bp-folder" />
            <FolderOpen className="bp-open" />
            <span>{name}</span>
          </summary>
          <Tree node={child} space={space} active={active} open={open} explorer={explorer} prefix={prefix + name + '/'} />
        </details>
      ))}
      {node.files.map((path) => (
        <button
          className="bp-file"
          key={path}
          title={path}
          aria-current={active?.space.id === space.id && active.path === path ? 'page' : undefined}
          onClick={() => open({ space, path })}
        >
          <FileCode2 />
          <span>{path.split('/').at(-1)}</span>
        </button>
      ))}
    </div>
  );
}
function extension(path: string) {
  const name = path.split('/').at(-1)!;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '확장자 없음';
}

function Root({
  space,
  active,
  open,
  query,
  extensions,
  explorer,
}: {
  space: Workbench;
  active?: FileRef;
  open: (file: FileRef) => void;
  query: string;
  extensions: string[];
  explorer: ReturnType<typeof useExplorer>;
}) {
  const tree = useMemo(
    () => buildTree(
      space.files.filter((path) =>
        path.toLowerCase().includes(query) && (!extensions.length || extensions.includes(extension(path))),
      ),
    ),
    [space, query, extensions],
  );
  if (!tree.folders.size && !tree.files.length) return <p className="bp-empty">일치하는 파일이 없습니다.</p>;
  return (
    <details open={explorer.folders.includes('')} className="bp-repo" data-ui-id={'blue-print.repo.' + space.id}>
      <summary title={space.repo + ' · ' + space.branch + ' · ' + space.commit} onClick={(event) => {
        event.preventDefault();
        explorer.toggle('');
      }}>
        <ChevronRight className="bp-arrow" />
        <Folder className="bp-folder" />
        <FolderOpen className="bp-open" />
        <span>
          {space.repo.split('/').at(-1)}
          <small>{space.branch}{copyLabel(space)}</small>
        </span>
      </summary>
      <Tree node={tree} space={space} active={active} open={open} explorer={explorer} prefix="" />
    </details>
  );
}
export default function BluePrintPage() {
  const [leftClosed, setLeftClosed] = useState(false);
  const [spaces, setSpaces] = useState<Workbench[]>([]);
  const [scopeId, setScopeId] = useState(() => {
    try {
      return localStorage.getItem('control-tower:bp:scope');
    } catch {
      return null;
    }
  });
  const [archive, setArchive] = useState<Workbench>();
  const selected = archive ?? spaces.find((space) => space.id === scopeId) ?? spaces[0];
  const [query, search] = useState('');
  const [extensions, setExtensions] = useState<string[]>([]);
  const explorer = useExplorer(selected, !!query.trim() || extensions.length > 0);
  // Keyed by commit: a kept older commit chosen on purpose stays visible.
  const [pulls, setPulls] = useState<Record<string, 'pulling' | 'failed' | undefined>>({});
  const [retry, setRetry] = useState(0);
  // The header leads to the home picture even while code is withheld; the picture holds no code.
  const [homeClicks, setHomeClicks] = useState(0);
  const [atHome, setAtHome] = useState(false);
  const blocked = selected && !atHome && pulls[selected.id + selected.commit];
  const fileTypes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const file of selected?.files ?? []) {
      const type = extension(file);
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    const names = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b));
    return { id: '', title: '확장자', names, counts };
  }, [selected]);
  const [active, setActive] = useState<FileRef>();
  const [code, setCode] = useState('');
  const [comments, setComments] = useState<Comment[]>();
  const [error, tell] = useState('');
  const [notes, showNotes] = useState(false);
  const width = useRightWidth();
  const [assembled, showAssembly] = useState(false);
  const [range, setRange] = useState({ start: 1, end: 1 });
  const { board, save, error: boardError } = useBoard(selected);
  const [iso, showIso] = useState(false);
  const [hiddenComments, hideComments] = useState(false);
  const [codeStyle, setCodeStyle, styleError] = useCodeStyle();
  const display = assembled ? (board?.parts.map((p) => p.code).join('\n') ?? '') : code;
  // What was open before the commit changed: the new commit has no explorer state of its own yet.
  const resume = useRef<{ file: string; tabs: string[]; pinned: string[] } | null>(null);
  const request = useRef(0);
  const pinned = explorer.pinned.filter((path) => selected?.files.includes(path));
  // Pinned files first: the order shown is the order closing a tab follows.
  const tabs = explorer.tabs.filter((path) => selected?.files.includes(path)).sort((a, b) => Number(pinned.includes(b)) - Number(pinned.includes(a)));
  const restored = useRef(false);
  const linked = useRef(false);
  function selectSpace(space: Workbench) {
    setScopeId(space.id);
    const current = spaces.find((item) => item.id === space.id);
    setArchive(current?.history?.some((item) => item.commit === space.commit) ? space : undefined);
    try {
      localStorage.setItem('control-tower:bp:scope', space.id);
    } catch {
      // The current tab can still switch workbenches without browser storage.
    }
    if (space.id === selected?.id && space.commit === selected.commit && space.branch === selected.branch) return;
    // A Pull of the same repository moves to a newer commit: its open files and pins come along.
    if (space.id === selected?.id) resume.current = { file: active?.path ?? explorer.file, tabs, pinned };
    request.current++;
    restored.current = false;
    setActive(undefined);
    setCode('');
    showAssembly(false);
    search('');
    setExtensions([]);
    tell('');
  }
  /** Opens a piece's file at its lines, from the isometric view. */
  function showPiece(part: { path: string; start: number; end: number }) {
    if (!selected?.files.includes(part.path)) return;
    showAssembly(false);
    const range = { start: part.start, end: part.end };
    if (active?.path === part.path) return setRange(range);
    // Opening a file resets the selection, so select after it.
    void open({ space: selected, path: part.path }).then(() => setTimeout(() => setRange(range), 300));
  }
  useEffect(() => {
    if (!selected || !explorer.ready || restored.current) return;
    restored.current = true;
    if (active && active.space.id === selected.id && active.space.commit === selected.commit) {
      explorer.update({ file: active.path, tabs: tabs.includes(active.path) ? tabs : [...tabs, active.path] });
      return;
    }
    const revision = request.current;
    const link = linked.current ? Promise.resolve(undefined) : requestedFile(spaces);
    linked.current = true;
    void link.then((file) => {
      if (revision !== request.current || active) return;
      if (file) {
        selectSpace(file.space);
        void open(file);
      } else if (resume.current && !explorer.file) {
        const kept = (paths: string[]) => paths.filter((path) => selected.files.includes(path));
        const { file: last, tabs: open_, pinned: held } = resume.current;
        const current = selected.files.includes(last) ? last : '';
        explorer.update({ file: current, tabs: kept(open_), pinned: kept(held) });
        if (current) void open({ space: selected, path: current }, true);
        resume.current = null;
      } else if (explorer.file && selected.files.includes(explorer.file)) {
        void open({ space: selected, path: explorer.file }, true);
      }
    }).catch(() => tell('연결된 커밋을 열 수 없습니다.'));
  }, [explorer.ready, selected]);

  function openTab(path: string) {
    // An index file is told apart by its folders.
    const name = path.split('/').slice(/(^|\/)index\.\w+$/.test(path) ? -3 : -1).join('/');
    if (tabs.includes(path)) return void toast(name + ' 탭이 이미 열려 있습니다.');
    explorer.update({ tabs: [...tabs, path] });
    toast(name + '(으)로 탭을 엽니다.');
  }
  function closeTabs(paths: string[], keep?: string) {
    const remaining = tabs.filter((item) => !paths.includes(item));
    const held = pinned.filter((item) => !paths.includes(item));
    if (!active || !paths.includes(active.path)) {
      explorer.update({ tabs: remaining, pinned: held });
      return;
    }
    // The asked-for file, else the nearest one to the right, else to the left.
    const index = tabs.indexOf(active.path);
    const next = keep && remaining.includes(keep) ? keep
      : tabs.slice(index).find((item) => remaining.includes(item)) ?? tabs.slice(0, index).reverse().find((item) => remaining.includes(item));
    explorer.update({ tabs: remaining, pinned: held, file: next ?? '' });
    if (next) {
      void open({ space: active.space, path: next }, true);
    } else {
      request.current++;
      setActive(undefined);
      setCode('');
      tell('');
    }
  }
  async function open(file: FileRef, restoring = false) {
    if (active?.path === file.path && active.space.id === file.space.id && active.space.commit === file.space.commit && !error)
      return;
    const revision = ++request.current;
    if (!restoring && file.space.id === selected?.id && file.space.commit === selected.commit)
      explorer.update({ file: file.path, tabs: tabs.includes(file.path) ? tabs : [...tabs, file.path] });
    setActive(file);
    showAssembly(false);
    setRange({ start: 1, end: 1 });
    setCode('');
    setComments(undefined);
    tell('');
    try {
      const result = await workbench<{ code: string; comments?: Comment[] }>('file', { ...ref(file), comments: true });
      if (revision === request.current) {
        setCode(result.code);
        setComments(result.comments);
        if (!restoring) {
          recordActivity(file.space, 'file', file.path);
        }
      }
    } catch {
      if (revision === request.current) tell('파일을 열 수 없습니다.');
    }
  }
  return (
    <div
      style={{ '--ct-right': width + 'px' } as React.CSSProperties}
      className="bp-root"
      data-left={leftClosed ? 'closed' : undefined}
      data-ui-id="blue-print"
      data-ui-info="Blue-Print 제품 작업대"
    >
      <aside className={leftClosed ? 'ct-left-closed' : undefined} data-ui-id="blue-print.left" data-ui-info="저장소와 파일 탐색기">
        <header className="ct-left-head" data-ui-id="blue-print.left.header" data-ui-info="Blue-Print 홈과 설정">
          <button
            className="brand"
            title="홈으로"
            onClick={() => {
              request.current++;
              setActive(undefined);
              // Home closes the open files; pinned ones stay.
              explorer.update({ file: '', tabs: pinned });
              tell('');
              setHomeClicks((n) => n + 1);
              setAtHome(true);
            }}
          >
            <span className="bp-brand-symbol">
              <Layers size={16} strokeWidth={1.7} />
            </span>
            <span className="bp-brand-name">BLUE-PRINT</span>
          </button>
          <SettingsButton tab="bp" name="Blue-Print" uiId="blue-print.left.header.settings" />
          <LeftToggle id="blue-print.left.header.collapse" collapsed={leftClosed} onToggle={() => setLeftClosed(!leftClosed)}/>
        </header>
        <WorkbenchPicker
          spaces={spaces}
          selected={selected}
          onList={setSpaces}
          onSelect={selectSpace}
          onNotes={() => showNotes(true)}
          onPull={(space, state) => { if (state === 'pulling') setAtHome(false); setPulls((all) => ({ ...all, [space.id + space.commit]: state })); }}
          retry={retry}
          onIso={board ? () => showIso(true) : undefined}
        />
        <div className="bp-file-search">
          <FilterMenu
            key={selected?.id + ':' + selected?.commit}
            label="확장자"
            groups={[fileTypes]}
            selected={extensions}
            onChange={setExtensions}
          />
          <label className="bp-search" data-ui-id="blue-print.left.search" data-ui-info="파일 검색">
            <Search />
            <input
              aria-label="파일 검색"
              placeholder="파일 검색"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {query && (
              <button aria-label="검색 지우기" onClick={() => search('')}>
                <X />
              </button>
            )}
          </label>
        </div>
        {explorer.error && <small role="alert">{explorer.error}</small>}
        <nav ref={explorer.nav} onScroll={explorer.scroll} aria-label="제품 작업대" data-ui-id="blue-print.left.tree" data-ui-info="저장소 루트와 폴더, 파일">
          {selected && !blocked && (
            <Root
              key={selected.id + selected.commit}
              space={selected}
              active={active}
              open={open}
              query={query.trim().toLowerCase()}
              extensions={extensions}
              explorer={explorer}
            />
          )}
        </nav>
      </aside>
      {blocked ? (
        <div className="bp-blocked" role="status" data-ui-id="blue-print.blocked" data-ui-info="최신 커밋을 받기 전에는 코드를 보여 주지 않음">
          <p>{blocked === 'pulling' ? 'GitHub에서 최신 커밋을 받는 중…' : 'GitHub에서 받지 못해 코드를 보여 주지 않습니다.'}</p>
          {blocked === 'failed' && <button onClick={() => setRetry((n) => n + 1)}>다시 받기</button>}
        </div>
      ) : active ? (
        <div className="bp-workspace">
          <section className="bp-source" data-ui-id="blue-print.source" data-ui-info="원본 파일">
            <header className="bp-tabbar" data-ui-id="blue-print.source.header" data-ui-info="열린 파일 탭">
              <Tabs
                tabs={tabs}
                pinned={pinned}
                active={active.path}
                open={(path) => void open({ space: active.space, path })}
                close={closeTabs}
                reorder={(next) => explorer.update({ tabs: next })}
                togglePin={(path) => explorer.update({ pinned: pinned.includes(path) ? pinned.filter((item) => item !== path) : [...pinned, path] })}
              />
            </header>
            <SourceViewer
              key={active.space.id + active.path + assembled}
              file={active}
              hidden={hiddenComments}
              hideComments={hideComments}
              text={display}
              comments={assembled ? undefined : comments}
              assembled={assembled}
              showOriginal={() => showAssembly(false)}
              onRange={setRange}
              range={range}
              code={codeStyle}
              setCode={setCodeStyle}
              open={(path) => void open({ space: active.space, path })}
              openTab={openTab}
              warning={boardError || styleError}
              error={error}
            />
            <footer className="bp-path" data-ui-id="blue-print.source.footer" data-ui-info="파일 경로와 기준 커밋">
              <span title={active.space.repo + ' / ' + (assembled ? board?.target : active.path)}>
                {active.space.repo} / {assembled ? board?.target : active.path}
              </span>
              <small title={active.space.commit}>
                <GitBranch />
                {active.space.branch} · {active.space.commit.slice(0, 8)}{copyLabel(active.space)}
              </small>
            </footer>
          </section>
          {board ? (
            <AssemblyPanel
              key={active.space.id + active.space.commit}
              file={active}
              code={code}
              range={range}
              setRange={setRange}
              board={board}
              save={save}
              error={boardError}
              open={(path) => void open({ space: active.space, path })}
              assembled={assembled}
              showAssembly={showAssembly}
              archived={!!archive}
            />
          ) : (
            <aside className="bp-right" data-ui-id="blue-print.right">
              <div className="bp-inspector" role="status">{boardError || '파편 기록을 읽는 중…'}</div>
            </aside>
          )}
        </div>
      ) : (
        <FeatureHome feature="bp" reset={homeClicks} onDefault={() => document.querySelector<HTMLButtonElement>('[data-ui-id="blue-print.left.tools"] button')?.click()}>{(showHelp) =>
          <div className="home-page">
            <img
              className="home-logo"
              src={logo}
              alt="Blue-Print"
              title="눌러서 Help 보기"
              onClick={showHelp}
              data-ui-id="blue-print.home.logo"
              data-ui-info="Blue-Print 홈: 누르면 Help"
            />
          </div>}</FeatureHome>
      )}
      {iso && board && selected && !blocked && <IsoView board={board} space={selected} save={save} show={showPiece} close={() => showIso(false)} />}
      {notes && selected && !blocked && <Notes space={selected} active={active} close={() => showNotes(false)} />}
    </div>
  );
}
