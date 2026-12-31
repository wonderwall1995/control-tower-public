import {WorkbenchDocs} from './WorkbenchDocs';
import { OPEN_KEY_TAGGING, SAFE_ROOM_RECENT } from '../keyTagging';
import { DocumentTools, PinDialog } from './DocumentTools';
import type { Pin } from './formatMarkdown';
import { Checklist } from "./Checklist";
import { Matrix } from "./Matrix";
import { Relations } from "./Relations";
import { Quality } from "./Quality";
import { Trace, trace, type Picked } from './Trace';
import { classify, labels, setCategory, type Category, type Feedback, type Penalty, type Suggestion } from '@control-tower/shared/safe-room/catalog.ts';
import { SettingsButton } from '../settings/SettingsButton';
import type { CSSProperties } from 'react';
import { RightResizer, useRightWidth } from '../rightSidebar';
import { toast } from '../toast';
import { DoorIcon } from '../icons';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { blocks, plain, headings, MEMO_DIR, type NoteKind, type NoteRole, fileType, isDataFile } from '@control-tower/shared/safe-room/links.ts';
import { api, type Note, type NoteSummary, type SearchHit, type SyncStatus } from './api';
import { headingFor, highlightQuote, renderNote } from './markdown';
import Connections, { type Target } from './Connections';
import Ask from './Ask';
import { DeleteDialog, MemoDialog, ReasonDialog, Reasons } from './MemoTools';
import type { LinkEnd, ReasonLink, Relation } from '@control-tower/shared/safe-room/reasons.ts';
import type { ConnectResult } from '@control-tower/shared/safe-room/passages.ts';
import Modal from './Modal';
import GraphView from './GraphView';
import { RelationPanels } from './RelationPanels';
import { docGraph, folderGraph, folderLabel, folderOf, visit, type Trail } from './graph';
import roomLogo from '../assets/logos/safe-room.png';
import { FeatureHome } from '../help/FeatureHome';
import './style.css';

/** quote: wording to highlight after opening; restore: scroll position to return to; notice: why a quote was not highlighted. */
type Tab = { path: string; mode: 'read' | 'edit'; note: Note | null; draft: string; error: string | null; anchor?: string; quote?: string; context?: string; restore?: number; notice?: string };
type Conn = { query: string; from: string; fromTitle: string; result: ConnectResult | null; error: string | null; loading: boolean; back: { path: string; scrollTop: number } };
type LeftPane = 'files' | 'search' | 'tags';
/** Which notes the tree and graph show (REQ-0014): current specs and decisions, history, or everything. */
type View = 'knowledge' | 'history' | 'all';
const VIEW_ROLES: Record<View, NoteRole[] | null> = { knowledge: ['knowledge', 'decision'], history: ['task', 'session', 'archive', 'decision'], all: null };
/** My memos show in the knowledge view too: a memo just made must not vanish from the tree. They stay proposals when a question is judged. */
const inView = (view: View, n: NoteSummary) => !VIEW_ROLES[view] || (view === 'knowledge' && isDataFile(n.path)) || VIEW_ROLES[view]!.includes(n.role) || (view === 'knowledge' && n.kind === 'memo');
// Two tabs (REQ-0051): '전체' is the everyday view without hidden records; the switch below adds them ('all').
const VIEW_LABEL: Record<Exclude<View, 'all'>, string> = { knowledge: '전체', history: '이력' };
const savedView = (): View => { const v = localStorage.getItem('safe-room.view'); return v === 'history' || v === 'all' ? v : 'knowledge'; };
type Folder = { name: string; path: string; folders: Map<string, Folder>; files: NoteSummary[] };

const ui = (id: string, info: string) => ({ 'data-ui-id': id, 'data-ui-info': info });
const KIND_LABEL: Record<NoteKind, string> = { ct: 'CT', tc: 'TC', memo: '메모' };
const dirty = (tab: Tab) => tab.note !== null && tab.draft !== tab.note.text;
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');


function matchesCategory(note: NoteSummary, category: Category | 'all') {
  const actual = note.classification.category;
  return category === 'all' || category === actual || (actual === 'both' && (category === 'product' || category === 'quality'));
}

function tree(notes: NoteSummary[]): Folder {
  const root: Folder = { name: '', path: '', folders: new Map(), files: [] };
  for (const note of notes) {
    const parts = note.path.split('/');
    let folder = root;
    for (const part of parts.slice(0, -1)) {
      const path = folder.path + part + '/';
      if (!folder.folders.has(part)) folder.folders.set(part, { name: part, path, folders: new Map(), files: [] });
      folder = folder.folders.get(part)!;
    }
    folder.files.push(note);
  }
  return root;
}

export default function SafeRoomPage({ active }: { active: boolean }) {
  const [workbench,showWorkbench]=useState(()=>location.pathname==='/safe-room'&&new URLSearchParams(location.search).get('workbench')==='1');
  const rightWidth = useRightWidth();
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [quality, setQuality] = useState<Record<string, boolean>>({});
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [pins, setPins] = useState<Pin[]>();
  const [highlight, setHighlight] = useState(false);
  const [savedPins, setSavedPins] = useState<Pin[]>([]);
  const [goto, setGoto] = useState<{ id: string }>();
  const [trail, setTrail] = useState<Trail>({ list: [], at: -1 });
  const editor = useRef<HTMLTextAreaElement>(null);
  const [recent, setRecent] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(SAFE_ROOM_RECENT) ?? '[]'); } catch { return []; } });
  useEffect(() => localStorage.setItem(SAFE_ROOM_RECENT, JSON.stringify(recent)), [recent]);
  const [scoring, setScoring] = useState(false);
  const [scoreRevision, setScoreRevision] = useState(0);
  const [current, setCurrent] = useState(0);
  const [homeClicks, setHomeClicks] = useState(0);
  const [left, setLeft] = useState<LeftPane>('files');
  const [collapsed, setCollapsed] = useState(false);
  const [rightOpen, setRightOpen] = useState(true);
  const [picked, setPicked] = useState<Record<string, Picked>>({});
  const [drafts, setDrafts] = useState<Record<string, boolean>>({});
  function markDraft(path: string, dirty: boolean) {
    setDrafts(old => old[path] === dirty ? old : { ...old, [path]: dirty });
  }
  function inspect(p: Picked) { setPicked(old => ({ ...old, [p.path]: p })); setRightOpen(true); setRightPane('tc'); }
  const [rightPane, setRightPane] = useState<'connect' | 'ask' | 'links' | 'tc' | 'outline'>('ask');
  // The centre shows the open documents or the node map, picked in its footer; each has its own header.
  const [relationStart, setRelationStart] = useState<Picked>();
  function showRelations(target: Picked) {
    setRelationStart(target);
    setMainPane('node');
  }
  const [chosenPane, setMainPane] = useState<'doc' | 'node' | 'matrix' | 'checklist'>('doc');
  const tabStrip = useRef<HTMLDivElement>(null);
  const [view, setViewState] = useState<View>(savedView);
  // The view is kept in .local (Settings › Safe-room, REQ-0027); localStorage only holds a copy for the first paint.
  // Read again whenever the page is shown, so a change made in Settings applies.
  // TC features are hidden unless Settings › Safe-room turns them on (REQ-0051).
  const [tcOn, setTcOn] = useState(() => localStorage.getItem('safe-room.tc') === 'on');
  useEffect(() => {
    if (!active) return;
    fetch('/api/settings/section/safe-room').then(r => r.ok ? r.json() : null).then((s: { values?: { view?: View; tc?: boolean } } | null) => {
      if (s) { setTcOn(s.values?.tc === true); localStorage.setItem('safe-room.tc', s.values?.tc === true ? 'on' : 'off'); }
      const v = s?.values?.view;
      if (v && v in VIEW_ROLES) { setViewState(v); localStorage.setItem('safe-room.view', v); }
    }).catch(() => {});
  }, [active]);
  const setView = (next: View) => {
    setViewState(next);
    localStorage.setItem('safe-room.view', next);
    // A save replaces the whole section, so the other values are read first and sent back.
    fetch('/api/settings/section/safe-room').then(r => { if (!r.ok) throw new Error(`${r.status}`); return r.json(); })
      .then((s: { values: object }) => fetch('/api/settings/section/safe-room', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: { ...s.values, view: next } }) }))
      .then(r => { if (!r.ok) throw new Error(`${r.status}`); }).catch(error => toast.error(`보기 방식을 저장하지 못했습니다: ${(error as Error).message}`));
  };
  const [category, filterCategory] = useState<Category | 'all'>('all');
  const treeRef = useRef<HTMLDivElement>(null);
  const flashNumber = useRef(0);
  const [flash, setFlash] = useState<{ path: string; file: boolean; selected: boolean; number: number }>();
  const [graphFolder, setGraphFolder] = useState<string | null>(null);
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => new Set(['docs/', MEMO_DIR.split('/')[0] + '/', MEMO_DIR]));
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [tag, setTag] = useState<string | null>(null);
  const [tagMode, setTagMode] = useState<'tag' | 'pin'>('tag');
  const [phrase, setPhrase] = useState<string | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reasons, setReasons] = useState<ReasonLink[]>([]);
  // Joining two passages: the first one waits here while the reader looks for the second.
  const [linkFrom, setLinkFrom] = useState<LinkEnd | null>(null);
  const [candidate, setCandidate] = useState<Suggestion | null>(null);
  const [linkTo, setLinkTo] = useState<LinkEnd | null>(null);
  const [conn, setConn] = useState<Conn | null>(null);
  // The connection pane exists only while a connection is open; without one the panel falls back to 질문.
  const mainPane = !tcOn && (chosenPane === 'matrix' || chosenPane === 'checklist') ? 'doc' : chosenPane;
  const pane = (rightPane === 'connect' && !conn) || (rightPane === 'tc' && !tcOn) ? 'ask' : rightPane;
  const connSeq = useRef(0);
  const readerRef = useRef<HTMLElement>(null);
  const tab = tabs[current] as Tab | undefined;
  const noteSet = useMemo(() => new Set(notes.map(n => n.path)), [notes]);
  useEffect(() => {
    if (tab?.note) setRecent(old => old[0] === tab.path ? old : [tab.path, ...old.filter(p => p !== tab.path)].slice(0, 20));
  }, [tab?.path, !!tab?.note]);
  const summary = tab && notes.find(n => n.path === tab.path);

  const refresh = useCallback(async () => {
    try { setNotes(await api.index()); setLoadError(null); } catch (e) { setLoadError((e as Error).message); }
    api.reasons().then(setReasons, e => setMessage(`연결 이유를 읽지 못함: ${(e as Error).message}`));
    api.pins().then(setSavedPins, e => setMessage(`핀을 읽지 못함: ${(e as Error).message}`));
    api.sync().then(setSync, e => setMessage(`싱크 상태를 읽지 못함: ${(e as Error).message}`));
  }, []);
  useEffect(() => { if (active) void refresh(); }, [active, refresh]);
  // /safe-room?note=<path> opens a note directly, so a note can be linked from outside.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const linked = params.get('note');
    const line = Number(params.get('line'));
    if (linked && line) {
      api.note(linked).then(async n => {
        const block = blocks(n.text).find(b => b.line === line);
        if (block) {
          const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(block.text));
          const fingerprint = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
          if (params.has('block') ? params.get('block') === fingerprint : params.get('hash') === n.hash) {
            open(linked, { anchor: block.anchor, quote: plain(block.text).replace(/^\[[ xX]\]\s+/, '') });
            return;
          }
        }
        open(linked);
        setMessage('체크리스트의 원문 위치가 바뀌었습니다. 다시 검토하세요.');
      }).catch(() => open(linked));
    } else if (linked) open(linked);
    const uid = new URLSearchParams(location.search).get('trace');
    if (uid) trace({ action: 'locate', uid }).then(r => {
      const item = r.impacts[0];
      if (!item) { setMessage('해제된 TC 연결입니다.'); return; }
      const exact = item.current?.raw === item.raw && item.current.anchor === item.anchor;
      open(item.path, exact ? { anchor: item.anchor, quote: item.quote } : {});
      inspect({ path: item.path, anchor: item.anchor, quote: item.quote });
    }, e => setMessage(e.message));
  }, []);

  const patch = (path: string, change: Partial<Tab> | ((tab: Tab) => Partial<Tab>)) =>
    setTabs(all => all.map(t => t.path === path ? { ...t, ...(typeof change === 'function' ? change(t) : change) } : t));

  const load = useCallback(async (path: string) => {
    try {
      const note = await api.note(path);
      // Keep an unsaved draft; refresh only what the user has not touched.
      patch(path, t => {
        if (!dirty(t)) return { note, draft: note.text, error: null };
        // The base hash belongs to the draft, even after a focus event, a pull or a link rewrite.
        if (t.note?.hash === note.hash) return {};
        return { error: '디스크 원문이 바뀌었습니다. 초안을 복사한 뒤 디스크 내용을 다시 열어 병합하세요.' };
      });
    } catch (e) { patch(path, { error: (e as Error).message }); }
  }, []);

  // Coming back to the page or the window picks up edits made on disk (agents, editors, pulls).
  useEffect(() => {
    if (!active) return;
    const back = () => { void refresh(); if (tab) void load(tab.path); };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [active, tab, refresh, load]);

  function reveal(path: string) {
    setOpenFolders(open => { const next = new Set(open); const parts = path.split('/'); for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join('/') + '/'); return next; });
  }

  function open(path: string, options: { anchor?: string; quote?: string; context?: string; restore?: number; newTab?: boolean; mode?: Tab['mode'] } = {}) {
    reveal(path);
    setMainPane('doc');
    const existing = tabs.findIndex(t => t.path === path);
    if (existing >= 0) {
      setCurrent(existing);
      patch(path, { anchor: options.anchor, quote: options.quote, context: options.context, restore: options.restore, notice: undefined, ...(options.mode ? { mode: options.mode } : {}) });
      void load(path);
      return;
    }
    const fresh: Tab = { path, mode: options.mode ?? 'read', note: null, draft: '', error: null, anchor: options.anchor, quote: options.quote, context: options.context, restore: options.restore };
    // Every document opened gets its own tab at the end of the header, which scrolls sideways when they no longer fit.
    setTabs(all => all.some(t => t.path === path) ? all : [...all, fresh]); setCurrent(tabs.length);
    void load(path);
  }

  function close(index: number) {
    const t = tabs[index]!;
    if (drafts[t.path] && !confirm('체크리스트의 미저장 메모를 버리고 문서를 닫을까요?')) return;
    if (dirty(t) && !confirm(`${fileName(t.path)}의 저장하지 않은 변경을 버릴까요?`)) return;
    markDraft(t.path, false);
    setTabs(all => all.filter((_, i) => i !== index));
    setCurrent(c => Math.max(0, c > index || c === tabs.length - 1 ? c - 1 : c));
  }

  async function save() {
    if (!tab?.note || !dirty(tab)) return;
    try {
      const note = await api.save(tab.path, tab.draft, tab.note.hash);
      patch(tab.path, t => ({
        note, draft: t.draft === tab.draft ? note.text : t.draft, error: null,
      }));
      void refresh();
    } catch (e) { patch(tab.path, { error: (e as Error).message }); }
  }

  // Closing or reloading the page would drop drafts silently: let the browser ask.
  const unsaved = tabs.some(dirty);
  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);

  async function newMemo(name: string) {
    setNaming(null);
    try {
      const note = await api.save(`${MEMO_DIR}${name}.md`, `# ${name}\n\n`, null);
      await refresh();
      open(note.path, { newTab: true, mode: 'edit' });
    } catch (e) { setMessage(`새 메모를 만들지 못함: ${(e as Error).message}`); }
  }

  async function renameMemo(name: string) {
    if (tab && drafts[tab.path] && !confirm('이름을 바꾸면 미저장 메모를 버립니다. 계속할까요?')) return;
    setNaming(null);
    if (!tab?.note) return;
    try {
      const done = await api.rename(tab.path, name, tab.note.hash);
      const note = await api.note(done.path);
      setTabs(all => all.map(t => t.path === tab.path ? { ...t, path: done.path, note, draft: note.text, error: null } : t));
      if (linkFrom?.path === tab.path) setLinkFrom({ ...linkFrom, path: done.path });
      for (const t of tabs) if (done.updated.includes(t.path)) void load(t.path);
      setMessage(`이름을 바꿨습니다.${done.updated.length ? ` 링크를 고친 메모 ${done.updated.length}개.` : ''}${done.outside.length ? ` 옛 이름을 가리키는 다른 문서 ${done.outside.length}개는 그대로입니다: ${done.outside.join(', ')}` : ''}`);
      void refresh();
    } catch (e) { patch(tab.path, { error: (e as Error).message }); }
  }

  async function deleteMemo() {
    if (tab && drafts[tab.path] && !confirm('미저장 메모도 버릴까요?')) return;
    setDeleting(false);
    if (!tab?.note) return;
    try {
      await api.remove(tab.path, tab.note.hash);
      setTabs(all => all.filter(t => t.path !== tab.path));
      setCurrent(c => Math.max(0, c - 1));
      if (linkFrom?.path === tab.path) setLinkFrom(null);
      setMessage(`${fileName(tab.path)} 메모를 지웠습니다.`);
      void refresh();
    } catch (e) { patch(tab.path, { error: (e as Error).message }); }
  }

  async function saveReason(reason: string, kind: Relation, reverse: boolean) {
    const from = candidate?.from ?? linkFrom;
    const to = candidate?.to ?? linkTo;
    if (!from || !to) return;
    try {
      setReasons(await api.addReason(reason, reverse ? to : from, reverse ? from : to, { kind, origin: candidate ? 'suggested' : 'manual' }));
      setCandidate(null);
      setLinkFrom(null); setLinkTo(null);
      setRightOpen(true); setRightPane('links');
      void refresh();
    } catch (e) { setCandidate(null); setLinkTo(null); setMessage(`잇지 못함: ${(e as Error).message}`); }
  }

  async function run(label: string, work: () => Promise<{ message: string }>) {
    setBusy(true);
    try { setMessage(`${label}: ${(await work()).message}`); } catch (e) { setMessage(`${label} 실패: ${(e as Error).message}`); }
    finally { setBusy(false); void refresh(); if (tab) void load(tab.path); }
  }

  // Connection view: the selected wording (or the current section's title) and where the reader was, to come back to.
  function connectWith(text: string) {
    const q = text.replace(/\s+/g, ' ').trim();
    if (!tab || q.length < 2) return;
    const id = ++connSeq.current;
    setConn({ query: q, from: tab.path, fromTitle: summary?.title ?? fileName(tab.path), result: null, error: null, loading: true, back: { path: tab.path, scrollTop: readerRef.current?.scrollTop ?? 0 } });
    setRightOpen(true);
    setRightPane('connect');
    // A slower answer to an older selection must not replace the newer one.
    api.connect(q, tab.path).then(result => { if (connSeq.current === id) setConn(c => c && { ...c, result, loading: false }); },
      e => { if (connSeq.current === id) setConn(c => c && { ...c, error: `연결을 읽지 못함: ${(e as Error).message}`, loading: false }); });
  }
  function closeConn() { connSeq.current++; setConn(null); readerRef.current?.focus({ preventScroll: true }); }
  function backConn() { if (conn) open(conn.back.path, { restore: conn.back.scrollTop }); closeConn(); }
  function currentSection(): string {
    const el = readerRef.current;
    if (!el) return '';
    const top = el.getBoundingClientRect().top + 8;
    const passed = [...el.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')].filter(h => h.getBoundingClientRect().top <= top);
    return (passed.at(-1) ?? el.querySelector('h1, h2, h3'))?.textContent ?? '';
  }

  // The tab being shown stays in sight in the scrolling header; the wheel scrolls the header sideways.
  useEffect(() => { tabStrip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [current, tabs.length, mainPane]);
  useEffect(() => {
    const el = tabStrip.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { el.scrollLeft += e.deltaY; e.preventDefault(); } };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [mainPane]);

  useEffect(() => {
    if (!active) return;
    const keys = (event: KeyboardEvent) => {
      if (document.body.dataset.inspecting !== undefined) return;
      if (event.key === 'Escape' && conn && !switcher && !committing) { event.preventDefault(); closeConn(); return; }
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'l' && event.shiftKey && tab?.mode === 'read') {
        event.preventDefault();
        const sel = getSelection();
        const inside = sel && !sel.isCollapsed && readerRef.current?.contains(sel.anchorNode);
        connectWith(inside ? sel.toString() : currentSection());
      }
      else if (key === 'o') { event.preventDefault(); setSwitcher(true); }
      else if (key === 's' && tab) { event.preventDefault(); void save(); }
      else if (key === 'e' && tab && !summary?.readOnly) { event.preventDefault(); patch(tab.path, { mode: tab.mode === 'read' ? 'edit' : 'read' }); }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });

  useEffect(() => {
    if (!query.trim()) { setHits([]); return; }
    const timer = setTimeout(() => { api.search(query).then(setHits, e => setMessage(`검색 실패: ${(e as Error).message}`)); }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  // Links inside rendered notes, the right pane and search results all route here.
  function follow(event: MouseEvent) {
    const a = (event.target as HTMLElement).closest('a');
    if (!a) return;
    if (a.dataset.note) { event.preventDefault(); open(a.dataset.note, { anchor: a.dataset.anchor, newTab: event.ctrlKey || event.metaKey || event.button === 1 }); }
    else if (a.dataset.tag) { event.preventDefault(); setLeft('tags'); setTagMode('tag'); setTag(a.dataset.tag); setCollapsed(false); }
    else if (a.getAttribute('href') === '#' || a.classList.contains('sr-unresolved')) event.preventDefault();
  }

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notes) for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [notes]);
  const backlinks = tab ? notes.filter(n => n.links.includes(tab.path)) : [];
  const outline = tab?.note ? headings(tab.draft) : [];
  // Pinned phrases → one pin per document that holds it; pins of renamed or deleted notes are left out.
  const pinned = useMemo(() => {
    const map = new Map<string, Pin[]>();
    for (const p of savedPins) if (notes.some(n => n.path === p.path)) {
      const list = map.get(p.quote) ?? [];
      if (!list.some(other => other.path === p.path)) map.set(p.quote, [...list, p]);
    }
    return new Map([...map].sort((a, b) => a[0].localeCompare(b[0])));
  }, [savedPins, notes]);
  const visible = useMemo(() => notes.filter(n => inView(view, n)), [notes, view]);
  const shown = useMemo(() => visible.filter(n => matchesCategory(n, category)), [visible, category]);
  const classification = useMemo(() => tab?.note && dirty(tab) ? classify(tab.path, tab.draft) : summary?.classification, [tab, summary]);
  // The "숨긴 기록 보기" switch: on = every note; off goes back to what was shown before it was switched on.
  const showingAll = view === 'all' && category === 'all';
  const beforeAll = useRef<[View, Category | 'all']>(['knowledge', 'all']);
  const toggleHidden = () => {
    if (!showingAll) { beforeAll.current = [view, category]; resetFilters(); return; }
    setView(beforeAll.current[0]); filterCategory(beforeAll.current[1]); setGraphFolder(null);
  };
  const resetFilters = () => {
    filterCategory('all');
    setGraphFolder(null);
    if (view !== 'all') setView('all');
  };
  const root = useMemo(() => tree(shown), [shown]);
  const graphNotes = useMemo(() => {
    const confirmed = new Map<string, Set<string>>();
    for (const { from, to, cycle } of reasons) {
      if (cycle) continue;
      if (from.path === to.path || from.state !== 'ok' || to.state !== 'ok') continue;
      const targets = confirmed.get(from.path) ?? new Set<string>();
      targets.add(to.path);
      confirmed.set(from.path, targets);
    }
    return shown.map(n => {
      const targets = confirmed.get(n.path);
      return targets ? { ...n, links: [...new Set([...n.links, ...targets])] } : n;
    });
  }, [shown, reasons]);
  const folders = useMemo(() => folderGraph(graphNotes), [graphNotes]);
  const docs = useMemo(() => graphFolder === null ? null : docGraph(graphNotes, graphFolder), [graphNotes, graphFolder]);

  function visitNode(path: string, selected: boolean, file = false) {
    if (selected) {
      setLeft('files');
      setCollapsed(false);
    } else if (left !== 'files' || collapsed) return;
    setFlash({ path, file, selected, number: ++flashNumber.current });
  }

  useLayoutEffect(() => {
    if (!flash) return;
    const row = Array.from(treeRef.current?.querySelectorAll<HTMLElement>(flash.file ? '[data-note]' : '[data-folder]') ?? [])
      .find(el => (flash.file ? el.dataset.note : el.dataset.folder) === flash.path);
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const timer = window.setTimeout(() => setFlash(undefined), 1200);
    return () => window.clearTimeout(timer);
  }, [flash]);

  function treeMarker(path: string, file = false) {
    return flash?.path === path && flash.file === file && <span key={flash.number} aria-hidden="true"
      className={file ? "sr-file-flash" : "sr-folder-flash"} data-selected={flash.selected}/>;
  }

  function folderView(folder: Folder): ReactNode {
    return <>
      {[...folder.folders.values()].sort((a, b) => a.name.localeCompare(b.name)).map(f => <div key={f.path}>
        <button type="button" className="sr-tree-row sr-tree-folder" data-folder={f.path.slice(0, -1)}
          data-open={openFolders.has(f.path) || flash?.path.startsWith(f.path) || undefined}
          onClick={() => setOpenFolders(open => { const next = new Set(open); if (!next.delete(f.path)) next.add(f.path); return next; })}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 3 7.5 6l-3 3"/></svg>{f.name}{treeMarker(f.path.slice(0, -1))}</button>
        {(openFolders.has(f.path) || flash?.path.startsWith(f.path)) && <div className="sr-tree-children">{folderView(f)}</div>}
      </div>)}
      {folder.files.sort((a, b) => a.path.localeCompare(b.path)).map(n =>
        <a key={n.path} href="#" data-note={n.path} className="sr-tree-row sr-tree-file" data-ext={fileType(n.path)} aria-current={tab?.path === n.path ? 'page' : undefined} title={n.path}>
          <span className="sr-kind" data-kind={n.kind} title={KIND_LABEL[n.kind]}/><span className="sr-filename">{fileName(n.path)}</span><span className="sr-category-tag">{labels[n.classification.category]}</span>{treeMarker(n.path, true)}</a>)}
    </>;
  }

  return <div className="sr-root" style={{ '--ct-right': `${rightWidth}px` } as CSSProperties} data-collapsed={collapsed || undefined} data-right={rightOpen ? undefined : 'closed'} {...ui('safe-room', 'Safe-room 문서 보조 프로젝트')}>
    <aside className="sr-left" onClick={follow} {...ui('safe-room.left', 'Safe-room 왼쪽 사이드바: 파일·검색·태그·싱크')}>
      <header className="sr-brand" {...ui('safe-room.left.header', 'Safe-room Header')}>
        {/* The icon and name lead back to the start picture; open tabs stay in the header. */}
        <button type="button" className="sr-home" title="처음 화면(그림)으로" onClick={() => { setMainPane('doc'); setCurrent(-1); setHomeClicks(n => n + 1); }} {...ui('safe-room.left.header.home', '아이콘·이름: 처음 화면(그림)으로, 열린 탭은 유지')}>
          <span className="sr-brand-symbol"><DoorIcon/></span><span className="sr-brand-name">SAFE-ROOM</span></button>
        <SettingsButton tab="safe-room" name="Safe-room" uiId="safe-room.left.header.settings"/>
        <button type="button" className="sr-collapse" aria-label={collapsed ? '사이드바 펼치기' : '사이드바 접기'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 3 4.5 6l3 3"/></svg></button>
      </header>
      <nav className="sr-left-tabs" aria-label="왼쪽 패널">
        {(['files', 'search', 'tags'] as const).map(p => <button key={p} type="button" aria-pressed={left === p} onClick={() => setLeft(p)} {...ui(`safe-room.left.${p}`, { files: '파일 트리', search: '전체 검색', tags: '태그 목록' }[p])}>
          {{ files: '파일', search: '검색', tags: '태그' }[p]}</button>)}
        <button type="button" onClick={()=>showWorkbench(true)} {...ui('safe-room.left.workbench','제품 작업대의 문서와 검토 기록')}>작업대</button>
      </nav>
      <div className="sr-left-tabs" role="group" aria-label="채점과 새 메모" data-ui-id="safe-room.left.actions" data-ui-info="채점과 새 메모">
        <button type="button" className="sr-score" onClick={() => setScoring(true)}
          {...ui('safe-room.left.score', '최근 문서의 연결 후보 채점')}>채점</button>
        <button type="button" className="sr-new" onClick={() => setNaming('new')} title={`${MEMO_DIR}에 새 메모`} {...ui('safe-room.left.new', '새 메모 만들기')}>+ 새 메모</button>
      </div>
      <div className="sr-views" role="group" aria-label="보기" {...ui('safe-room.left.view', '트리·그래프에 보일 문서: 전체(명세·결정·메모·데이터)·이력(작업·세션·원본·결정), 숨긴 기록은 아래 스위치')}>
        <button type="button" className="sr-pin-open" aria-label="태그·핀 맥락 문서" title="태그·핀 맥락 문서 작성(KT Key 노트)" onClick={() => window.dispatchEvent(new Event(OPEN_KEY_TAGGING))} {...ui('safe-room.left.view.pin', 'Tagging: 이 화면에서 Key 노트 창을 열어 태그·핀 맥락 문서 작성')}>
          Tagging</button>
        {(['knowledge', 'history'] as const).map(v => <button key={v} type="button" aria-pressed={view === v || (v === 'knowledge' && view === 'all')}
          onClick={() => { if (v === 'knowledge' && view === 'all') return; setView(v); setGraphFolder(null); }}>{VIEW_LABEL[v]}</button>)}
        <span className="sr-muted" title="트리·그래프에 보이는 문서 / 전체(검색·빠른 열기·질문은 언제나 전체에서 찾음)">{shown.length} / {notes.length}</span>
      </div>
      <label className="sr-category" {...ui('safe-room.left.category', '파일 트리와 노드의 문서 분류')}>
        문서 분류
        <select value={category} onChange={e => { filterCategory(e.target.value as Category | 'all'); setGraphFolder(null); setLeft('files'); }}>
          <option value="all">전체 ({visible.length})</option>
          {(Object.keys(labels) as Category[]).map(key =>
            <option value={key} key={key}>{labels[key]} ({visible.filter(n => matchesCategory(n, key)).length})</option>)}
        </select>
      </label>
      <div className="sr-left-body">
        {loadError && <p className="sr-error" role="alert">문서 목록을 읽지 못함: {loadError}</p>}
        {left === 'files' && <div className="sr-tree" ref={treeRef}>
          {(mainPane === 'node' || flash?.path === '') && root.files.length > 0 &&
            <div className="sr-tree-row sr-tree-folder sr-tree-root" data-folder="">루트{treeMarker('')}</div>}
          {!shown.length && <p className="sr-muted">이 보기에 해당하는 문서가 없습니다.</p>}{folderView(root)}</div>}
        {left === 'search' && <div className="sr-search">
          <input type="search" placeholder="전체 문서 검색" value={query} onChange={e => setQuery(e.target.value)} autoFocus/>
          {query.trim() && <p className="sr-muted">{hits.length >= 200 ? '200개 이상' : `${hits.length}개`}</p>}
          {hits.map((h, i) => <a key={i} href="#" data-note={h.path} className="sr-hit"><span className="sr-hit-path"><span className="sr-ext" data-ext={fileType(h.path)} aria-hidden="true"/>{h.path}{h.line ? `:${h.line}` : ''}</span><span>{h.text}</span></a>)}
        </div>}
        {left === 'tags' && <div className="sr-tags" {...ui('safe-room.left.tags.list', '태그·핀 문구 목록: 누르면 바로 아래에 해당 문서')}>
          <div className="sr-tags-mode" role="group" aria-label="태그·핀 전환" {...ui('safe-room.left.tags.mode', '태그·핀 토글')}>
            {(['tag', 'pin'] as const).map(m => <button key={m} type="button" aria-pressed={tagMode === m} onClick={() => setTagMode(m)}>{m === 'tag' ? '태그' : '핀'}</button>)}
          </div>
          {tagMode === 'tag' ? <>
            {tags.length === 0 && <p className="sr-muted">아직 태그가 없습니다. 문서에 #태그 를 적으면 여기 모입니다.</p>}
            {tags.map(([t, count]) => <Fragment key={t}>
              <button type="button" aria-expanded={tag === t} onClick={() => setTag(tag === t ? null : t)}>#{t}<span>{count}</span></button>
              {tag === t && <div className="sr-tag-docs">{notes.filter(n => n.tags.includes(t)).map(n => <a key={n.path} href="#" data-note={n.path} title={n.path} className="sr-tree-row sr-tree-file"><span className="sr-ext" data-ext={fileType(n.path)} aria-hidden="true"/>{fileName(n.path)}</a>)}</div>}
            </Fragment>)}
          </> : <>
            {pinned.size === 0 && <p className="sr-muted">아직 핀이 없습니다. 문서에서 구절을 고르고 핀 버튼을 누르면 여기 모입니다.</p>}
            {[...pinned].map(([quote, list]) => <Fragment key={quote}>
              <button type="button" title={quote} aria-expanded={phrase === quote} onClick={() => setPhrase(phrase === quote ? null : quote)}><q>{quote}</q><span>{list.length}</span></button>
              {phrase === quote && <div className="sr-tag-docs">{list.map(pin => <button key={pin.path} type="button" className="sr-tree-row sr-tree-file" title={pin.path}
                onClick={() => open(pin.path, { quote, anchor: pin.anchor || undefined })}><span className="sr-ext" data-ext={fileType(pin.path)} aria-hidden="true"/>{fileName(pin.path)}</button>)}</div>}
            </Fragment>)}
          </>}
        </div>}
      </div>
      <footer className="sr-sync" {...ui('safe-room.sync', 'Git 싱크: 문서 변경·당겨오기·커밋·푸시')}>
        <button type="button" role="switch" aria-checked={showingAll} className="sr-show-hidden" onClick={toggleHidden} title="현재 보기 밖의 기록까지 모두 보기" {...ui('safe-room.sync.show-hidden', '숨긴 기록 보기 토글')}>
          <span>숨긴 기록 보기</span><i aria-hidden="true"/></button>
        <div className="sr-sync-state">{sync ? <>
          <span title={sync.upstream ?? '추적 브랜치 없음'}>{sync.branch ?? '(분리된 HEAD)'}</span>
          <span>문서 변경 {sync.files.length}</span>
          {sync.upstream && <span title="마지막으로 원격을 확인한 시점 기준">↑{sync.ahead} ↓{sync.behind}</span>}
        </> : '싱크 상태 확인 중'}</div>
        <div className="sr-sync-actions">
          <button type="button" disabled={busy} onClick={() => void run('당겨오기', api.pull)}>당겨오기</button>
          <button type="button" disabled={busy || !sync?.files.length} onClick={() => setCommitting(true)}>커밋</button>
          <button type="button" disabled={busy || !sync?.upstream} onClick={() => void run('푸시', api.push)}>푸시</button>
        </div>
        {message && <p className="sr-sync-message" role="status">{message}</p>}
      </footer>
    </aside>

    <main className="sr-main" data-pane={mainPane} {...ui('safe-room.main', '가운데: 아래 탭으로 문서(열린 문서 탭)와 노드(관계도)를 오감')}>
      {mainPane === 'doc' ? <div className="sr-tabbar sr-doc-tabs" {...ui('safe-room.main.header.doc', '문서 Header: 연 문서마다 탭, 넘치면 가로 스크롤')}>
        <div className="sr-tabs" role="tablist" ref={tabStrip}>
        {tabs.map((t, i) => <div key={t.path} role="tab" aria-selected={i === current} className="sr-tab" title={t.path} onClick={() => setCurrent(i)} onAuxClick={e => { if (e.button === 1) close(i); }}>
          <span>{fileName(t.path)}{dirty(t) || drafts[t.path] ? ' ●' : ''}</span>
          <button type="button" className="sr-icon-button" aria-label={`${fileName(t.path)} 닫기`} onClick={e => { e.stopPropagation(); close(i); }}><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg></button>
        </div>)}
        </div>
        <div className="sr-tabbar-tools">
          {tab && summary?.readOnly && <span className="sr-readonly" title="원본과 지난 세션 기록, '읽기 전용'으로 표시한 문서는 여기서 고치지 않습니다" {...ui('safe-room.main.readonly', '읽기 전용 문서 표시')}>읽기 전용</span>}
          {tab && summary?.movable && <>
            <button type="button" disabled={dirty(tab)} title={dirty(tab) ? '먼저 저장하세요' : undefined} onClick={() => setNaming('rename')} {...ui('safe-room.main.rename', '메모 이름 바꾸기')}>이름 바꾸기</button>
            <button type="button" onClick={() => setDeleting(true)} {...ui('safe-room.main.delete', '메모 삭제(확인 모달)')}>삭제</button>
          </>}
          {tab?.mode === 'edit' && <button type="button" disabled={!dirty(tab)} onClick={() => void save()} title="Ctrl+S">저장</button>}
          <button type="button" onClick={() => setRightOpen(!rightOpen)} aria-pressed={rightOpen} title="오른쪽 패널">≡</button>
        </div>
      </div>
      : mainPane === 'matrix' || mainPane === 'checklist' ? <div className="sr-tabbar sr-nodebar">
        <span>{mainPane === 'matrix' ? 'TC 추적성' : '회귀 체크리스트'}</span>
        {mainPane === 'checklist' && <span className="sr-nodebar-hint">{tab?.path}</span>}
        <div className="sr-tabbar-tools"><button type="button" onClick={() => setRightOpen(!rightOpen)} aria-pressed={rightOpen} title="오른쪽 패널">≡</button></div>
      </div>
      : <div className="sr-tabbar sr-nodebar"  {...ui('safe-room.main.header.node', '노드 Header: 폴더 관계 ↔ 고른 폴더')}>
        {relationStart ? <button onClick={() => setRelationStart(undefined)}>← 폴더 관계</button> : <div className="sr-crumb">
          {graphFolder === null ? <span>폴더 관계</span>
            : <><button type="button" onClick={() => setGraphFolder(null)}>← 폴더 관계</button><span title={graphFolder || '루트'}>{folderLabel(graphFolder)}</span></>}
        </div>}
        {relationStart ? <span>구절 관계</span> : <span className="sr-muted sr-nodebar-hint">{graphFolder === null ? '폴더에 마우스를 올리면 상위 경로가 보이고, 누르면 문서 관계가 열립니다.' : '점선은 문서 간 연결입니다. 노드를 누르면 선택하고, 두 번 누르면 문서가 열립니다.'}</span>}
        <div className="sr-tabbar-tools"><button type="button" onClick={() => setRightOpen(!rightOpen)} aria-pressed={rightOpen} title="오른쪽 패널">≡</button></div>
      </div>}
      {mainPane === 'doc' && <>
      {!tab && <FeatureHome feature="safe-room" reset={homeClicks} onDefault={() => setMainPane('node')}>{open => <div className="sr-empty"><img className="sr-logo" src={roomLogo} alt="Safe-room 홈 그림: 사이프러스 섬과 배" title="눌러서 Help 보기" onClick={open} data-ui-id="safe-room.main.logo" data-ui-info="Safe-room 홈 그림(열린 문서가 없을 때), 누르면 Help(Help를 끄면 노드 관계도)"/><p>왼쪽에서 문서를 고르거나 Ctrl+O로 찾으세요.</p><p className="sr-muted">control-tower 문서 {notes.length}개</p></div>}</FeatureHome>}
      {tab && <div className="sr-view">
        <div className="sr-path">
          <button type="button" className="sr-back-node" onClick={() => setMainPane('node')}
            title="노드 화면으로 돌아가기" {...ui('safe-room.main.back-node', '노드 화면으로 돌아가기')}>노드</button>
          <span className="sr-path-text" title={tab.path}>{tab.path}</span>{summary && <span className="sr-kind-label" data-kind={summary.kind}>{KIND_LABEL[summary.kind]}</span>}
          {tcOn && tab.note && !dirty(tab) && tab.mode === 'read' && !isDataFile(tab.path) && <button type="button" className="sr-quality-toggle" aria-pressed={!!quality[tab.path]}
            onClick={() => setQuality(old => ({ ...old, [tab.path]: !old[tab.path] }))}>검증 표시</button>}
          {classification && !isDataFile(tab.path) && <button className="sr-classification"  title={classification.why.join(' · ')} onClick={() => { setRightOpen(true); setRightPane('links'); }}>{labels[classification.category]}</button>}
          {summary && (!inView(view, summary) || !matchesCategory(summary, category)) && <span className="sr-outside-view">지금 보기에서 숨긴 문서(트리·그래프에 없음) <button type="button" onClick={resetFilters}>모두 보기</button></span>}</div>
        {tcOn && quality[tab.path] && classification && <div className="sr-source">
          {classification.manual ? '직접 지정' : '자동 분류'} · {classification.why.join(' · ')}
        </div>}
        {linkFrom && <p className="sr-notice sr-linking" role="status">이을 구절을 고르는 중: <q>{linkFrom.quote.slice(0, 80)}</q> 다른 문서나 이 문서에서 두 번째 구절을 고르고 "여기에 잇기"를 누르세요. <button type="button" onClick={() => setLinkFrom(null)}>그만두기</button></p>}
        {tab.notice && <p className="sr-notice" role="status">{tab.notice}</p>}
        {tab.error && <p className="sr-error" role="alert">{tab.error} <button type="button" onClick={() => {
          if (dirty(tab) && !confirm('이 초안을 버리고 디스크 내용을 열까요?')) return;
          patch(tab.path, t => ({ draft: t.note?.text ?? t.draft }));
          void load(tab.path);
        }}>디스크 내용 다시 열기</button></p>}
        {tab.note === null ? <p className="sr-muted">불러오는 중</p>
          : isDataFile(tab.path) ? <pre className="sr-data" {...ui('safe-room.main.data', '.md가 아닌 파일 원문(읽기 전용)')}>{tab.draft}</pre>
          : tab.mode === 'edit' ? <textarea ref={editor} className="sr-editor" value={tab.draft} spellCheck={false} onChange={e => patch(tab.path, { draft: e.target.value })} aria-label={`${tab.path} 원문 편집`}/>
          : <Reader highlight={highlight} quality={tcOn && quality[tab.path] && !dirty(tab) && tab.note
            ? <Quality key={tab.path + tab.note.hash} path={tab.path} hash={tab.note.hash} reader={readerRef} reasons={reasons} open={inspect}/>
            : null} text={tab.draft} path={tab.path} notes={noteSet} anchor={tab.anchor} quote={tab.quote} context={tab.context} restore={tab.restore} articleRef={readerRef}
            onGraph={(quote, anchor) => showRelations({ path: tab.path, quote, anchor })}
            onTrace={tcOn ? (quote, anchor) => inspect({ path: tab.path, quote, anchor }) : undefined} onClick={follow} onConnect={connectWith} linking={linkFrom !== null} onLink={(quote, at) => { const end = { path: tab.path, anchor: at, quote, hash: tab.note?.hash }; if (linkFrom) setLinkTo(end); else setLinkFrom(end); }} onNotice={notice => patch(tab.path, { notice })}/>}
      </div>}
      </>}
      {mainPane === 'checklist' && (!tab?.note || dirty(tab) || isDataFile(tab.path)) && <p className="sr-empty-checklist">저장된 문서를 열어 주세요.</p>}
      {tabs.map(t => t.note && !isDataFile(t.path) && (tcOn || drafts[t.path]) && <div key={t.path} className="sr-checklist-pane"
        hidden={mainPane !== 'checklist' || tab !== t || dirty(t)}>
        <Checklist path={t.path} hash={t.note.hash} onDirty={markDraft}/>
      </div>)}
      {mainPane === 'matrix' && <Matrix path={tab?.note && !dirty(tab) && !isDataFile(tab.path) ? tab.path : undefined} hash={tab?.note?.hash}
        open={target => open(target.path, target)}
        inspect={target => { open(target.path, target); inspect(target); }}/>}
      {relationStart && <div className="sr-relation-pane" hidden={mainPane !== 'node'}><Relations key={JSON.stringify(relationStart)}
        tc={tcOn} start={relationStart} reasons={reasons} open={target => open(target.path, target)}
        inspect={target => { open(target.path, target); inspect(target); }}/></div>}
      {mainPane === 'node' && !relationStart && <section className="sr-nodeview" {...ui('safe-room.main.node', graphFolder === null ? '폴더 사이 관계' : '고른 폴더 안 문서 관계와 다른 폴더 연결 문서')}>
        {graphFolder === null
          ? <GraphView folder={null} onVisit={visitNode} graph={folders} view="folders" active={tab ? folderOf(tab.path) : undefined} onPick={setGraphFolder} label="폴더 관계 그래프" fill={1.4} out={5} spread={1.6}/>
          : <GraphView folder={graphFolder} onVisit={(id, selected) => visitNode(id, selected, true)} graph={docs!} view={'docs:' + graphFolder} active={tab?.path} onPick={path => open(path)} label={`${graphFolder || '루트'} 안 문서 관계 그래프`} docs fill={1.4} out={5} spread={1.6} goto={goto}
              chosen={trail.list[trail.at]} onSelect={id => setTrail(old => visit(old, id))}
              panels={id => <RelationPanels id={id} notes={shown} reasons={reasons} pins={savedPins} trail={trail} setTrail={setTrail}
                onGo={path => { setTrail(old => visit(old, path)); setGraphFolder(folderOf(path)); setGoto({ id: path }); visitNode(path, true, true); }}/>}/>}
        {graphFolder !== null && <div className="sr-outside" onClick={follow} {...ui('safe-room.main.node.outside', '다른 폴더와 연결된 문서 목록')}>
          <h3>다른 폴더와 연결된 문서 <span>{docs!.outside.reduce((sum, g) => sum + g.notes.length, 0)}</span></h3>
          {!docs!.outside.length && <p className="sr-muted">이 폴더 밖과 이어진 문서가 없습니다.</p>}
          {docs!.outside.map(g => <div key={g.folder} className="sr-outside-group">
            <button type="button" className="sr-outside-folder" title={`${g.folder || '루트'} 관계 보기`} onClick={() => setGraphFolder(g.folder)}>{g.folder || '루트'}</button>
            {g.notes.map(n => <a key={n.path} href="#" data-note={n.path} title={`${fileName(n.path)}.md
${n.path}`}>{n.title}</a>)}
          </div>)}
        </div>}
      </section>}
      <DocumentTools note={mainPane === 'doc' && tab && !isDataFile(tab.path) ? tab.note : undefined} text={tab?.draft ?? ''}
        editing={mainPane === 'doc' && tab?.mode === 'edit'} readOnly={summary?.readOnly ?? true}
        reader={readerRef} editor={editor} highlight={highlight}
        toggle={() => { if (tab) patch(tab.path, { mode: tab.mode === 'read' ? 'edit' : 'read' }); }}
        toggleTags={() => setHighlight(value => !value)}
        update={draft => { if (tab) patch(tab.path, { draft }); }}
        pin={setPins} notify={notice => { if (tab) patch(tab.path, { notice }); }}/>
      <footer className="sr-mainfoot" role="tablist" aria-label="가운데 보기" {...ui('safe-room.main.footer', '가운데 보기 고르기: 문서·노드')}>
        {(tcOn ? ['doc', 'node', 'matrix', 'checklist'] as const : ['doc', 'node'] as const).map(p => <button key={p} type="button" role="tab" aria-selected={mainPane === p} onClick={() => setMainPane(p)} {...ui(`safe-room.main.footer.${p}`, p === 'doc' ? '열린 문서 보기' : p === 'node' ? '노드 관계도 보기' : p === 'matrix' ? 'TC 검증과 변경 영향' : '회귀 체크리스트 재생성')}>{p === 'doc' ? '문서' : p === 'node' ? '노드' : p === 'matrix' ? '검증' : '재생성'}</button>)}
      </footer>
    </main>

    <aside hidden={!rightOpen} className="sr-right" onClick={follow} {...ui('safe-room.right', '오른쪽 사이드바: 연결·질문·링크·개요')}>
      <RightResizer id="safe-room.right.resize"/>
      <nav className="sr-right-tabs" aria-label="오른쪽 패널" {...ui('safe-room.right.header', '오른쪽 Header: 패널 전환')}>
        {([...(conn ? ['connect'] as const : []), 'ask', 'links', 'tc', 'outline'] as const).filter(p => tcOn || p !== 'tc').map(p => <button key={p} type="button" aria-pressed={pane === p} onClick={() => setRightPane(p)} {...ui(`safe-room.right.${p}`, { connect: '고른 구절의 연결 보기', ask: '열린 문서 없이 질문해 근거 찾기', tc: '검증 구절과 TC 추적', links: '백링크·나가는 링크', outline: '제목 목차' }[p])}>
          {{ connect: '연결', ask: '질문', tc: tab && drafts[tab.path] ? 'TC • 미저장' : 'TC', links: '링크', outline: '개요' }[p]}</button>)}
      </nav>
      {pane === 'connect' && conn && <Connections {...conn} go={(t: Target) => open(t.path, { anchor: t.anchor, quote: t.quote, context: t.context, newTab: t.newTab })} back={backConn} close={closeConn}
        search={q => { setLeft('search'); setQuery(q); setCollapsed(false); }}/>}
      {pane === 'tc' && (!tab?.note || dirty(tab) || isDataFile(tab.path)) && <p>저장된 문서를 열어 주세요.</p>}
      {tcOn && tabs.map(t => t.note && !isDataFile(t.path) && <div key={t.path} hidden={pane !== 'tc' || tab !== t || dirty(t)}
        className="sr-review" data-document={t.path}>
        <Trace path={t.path} hash={t.note.hash} pick={picked[t.path]}
          active={rightOpen && pane === 'tc' && tab === t && !dirty(t)}/>
      </div>)}
      {pane === 'ask' && <Ask go={(t: Target) => open(t.path, { anchor: t.anchor, quote: t.quote, newTab: t.newTab })}/>}
      {pane === 'links' && <>
        {tab?.note && !isDataFile(tab.path) && summary && classification && <section>
          <h3>문서 분류 · {classification.manual ? '직접 지정' : '자동'}</h3>
          <label className="sr-category">
            {labels[classification.category]}
            <select aria-label="문서 분류 지정" disabled={summary.readOnly} value={classification.manual ? classification.category : 'auto'}
              onChange={e => {
                const choice = e.target.value as Category | 'auto';
                patch(tab.path, t => ({ mode: 'edit', draft: setCategory(t.draft, choice) }));
              }}>
              <option value="auto">자동 분류</option>
              {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <small>{classification.why.join(' · ')}</small>
          {dirty(tab) && <small>저장하면 분류와 연결 후보를 갱신합니다.</small>}
        </section>}
        {tab?.note && !dirty(tab) && !isDataFile(tab.path) && <Suggestions key={tab.path + scoreRevision} path={tab.path} notes={notes} reasons={reasons}
          disabled={!!linkFrom} join={setCandidate}/>}
        {tab && <Reasons path={tab.path} reasons={reasons} go={t => open(t.path, { anchor: t.anchor, quote: t.quote, newTab: t.newTab })}/>}
        <details className="sr-links-fold"><summary>백링크 <span>{backlinks.length}</span></summary>
          {tab ? backlinks.map(n => <a key={n.path} href="#" data-note={n.path} title={n.path}>{n.title}<small>{n.path}</small></a>) : null}
          {tab && !backlinks.length && <p className="sr-muted">이 문서를 가리키는 문서가 없습니다.</p>}</details>
        <details className="sr-links-fold"><summary>나가는 링크 <span>{summary?.links.length ?? 0}</span></summary>
          {summary?.links.map(p => <a key={p} href="#" data-note={p} title={p}>{notes.find(n => n.path === p)?.title ?? p}<small>{p}</small></a>)}</details>
      </>}
      {pane === 'outline' && <section>
        {!outline.length && <p className="sr-muted">{tab ? '제목이 없는 문서입니다.' : '문서를 열면 제목 목차가 보입니다.'}</p>}
        {outline.map((h, i) => <a key={i} href="#" className="sr-outline" data-level={h.level} onClick={e => { e.preventDefault(); if (tab) patch(tab.path, { mode: 'read', anchor: h.slug + '#' + i }); }}>{h.text}</a>)}</section>}
    </aside>

    {pins && <PinDialog pins={pins} saved={savedPins.filter(p => p.path === pins[0]?.path)} onClose={() => setPins(undefined)}
      onSave={async (path, list) => { setSavedPins(await api.savePins(path, list)); }}/>}
    {/* REQ-0051: only the way in. What the panel holds, shared with KT, is the next REQ. */}
    {scoring && <ScoreDialog paths={recent.filter(path => !isDataFile(path) && notes.some(n => n.path === path))}
      reasons={reasons} onClose={() => setScoring(false)} onChange={() => setScoreRevision(n => n + 1)}/>}
    {workbench && <WorkbenchDocs close={()=>showWorkbench(false)}/>}
    {switcher && <QuickSwitcher notes={notes} onClose={() => setSwitcher(false)} onOpen={(path, newTab) => { setSwitcher(false); open(path, { newTab }); }}/>}
    {committing && sync && <CommitDialog files={sync.files} onClose={() => setCommitting(false)} onCommit={(text, paths) => { setCommitting(false); void run('커밋', () => api.commit(text, paths)); }}/>}
    {naming && <MemoDialog taken={noteSet} current={naming === 'rename' ? tab?.path : undefined} onClose={() => setNaming(null)} onDone={name => void (naming === 'rename' ? renameMemo(name) : newMemo(name))}/>}
    {deleting && tab && <DeleteDialog path={tab.path} links={backlinks.length} committed={!sync || sync.files.find(f => f.path === tab.path)?.state !== '새 문서'} onClose={() => setDeleting(false)} onDelete={() => void deleteMemo()}/>}
    {candidate && <ReasonDialog from={candidate.from} to={candidate.to} onClose={() => setCandidate(null)} onSave={saveReason}/>}
    {linkFrom && linkTo && <ReasonDialog from={linkFrom} to={linkTo} onClose={() => setLinkTo(null)} onSave={saveReason}/>}
  </div>;
}

function Reader({ highlight, quality, text, path, notes, anchor, quote, context, restore, articleRef, onClick, onConnect, onNotice, linking, onGraph, onTrace, onLink }: {
  text: string; path: string; notes: ReadonlySet<string>; anchor?: string; quote?: string; context?: string; restore?: number;
  articleRef: RefObject<HTMLElement | null>; onClick: (e: MouseEvent) => void; onConnect: (text: string) => void; onNotice: (notice: string | undefined) => void;
  highlight: boolean;
  quality: React.ReactNode;
  onGraph: (quote: string, anchor: string) => void;
  linking: boolean; onTrace?: (quote: string, anchor: string) => void; onLink: (quote: string, anchor: string) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [pick, setPick] = useState<{ text: string; anchor: string; x: number; y: number } | null>(null);
  useLayoutEffect(() => { renderNote(articleRef.current!, text, path, notes); }, [text, path, notes]);
  useLayoutEffect(() => {
    const el = articleRef.current!;
    if (restore !== undefined) { CSS.highlights?.delete('sr-quote'); el.scrollTop = restore; return; }
    const section = anchor?.split('#')[0];
    if (section) headingFor(el, section)?.scrollIntoView({ block: 'start' });
    else el.scrollTop = 0;
    if (!quote) { CSS.highlights?.delete('sr-quote'); return; }
    const found = highlightQuote(el, quote, section, context);
    onNotice(found === 'one' ? undefined : found === 'ambiguous'
      ? '같은 구절이 여러 곳에 있어 절까지만 열었습니다. 원하는 위치를 다시 골라 주세요.'
      : '이 구절을 원문에서 찾지 못해 절까지만 열었습니다. 그사이 문서가 바뀌었을 수 있습니다.');
  }, [anchor, quote, context, restore, text]); // not onNotice: it is a new closure every render and would re-run the scroll
  // A selection inside the note shows a "연결 보기" button next to it; selecting alone changes nothing else.
  useEffect(() => {
    const update = () => {
      const sel = getSelection(), el = articleRef.current, box = wrap.current;
      const value = sel && !sel.isCollapsed && el?.contains(sel.anchorNode) && el.contains(sel.focusNode) ? sel.toString().replace(/\s+/g, ' ').trim() : '';
      if (value.length < 2 || !box) { setPick(null); return; }
      const r = sel!.getRangeAt(0).getBoundingClientRect(), w = box.getBoundingClientRect();
      // The section the selection starts in: the last heading before it.
      const start = sel!.getRangeAt(0).startContainer;
      const head = [...el!.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(h => h.contains(start) || h.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
      setPick({ text: value, anchor: head?.id ?? '', x: Math.min(r.right - w.left, w.width - 170), y: r.bottom - w.top + 4 });
    };
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  }, [articleRef]);
  return <div ref={wrap} className="sr-reader-wrap">
    {quality}
    <article data-highlight={highlight} ref={articleRef} tabIndex={-1} className="sr-reader" onClick={onClick} onAuxClick={onClick} onScroll={() => setPick(null)}/>
    {pick && <div className="sr-connect-pick" style={{ left: pick.x, top: pick.y }} onMouseDown={e => e.preventDefault()}>
      <button type="button" title="이 구절의 같은 표현·결정·근거 보기 (Ctrl+Shift+L)" onClick={() => { onConnect(pick.text); setPick(null); }} data-ui-id="safe-room.main.connect" data-ui-info="선택한 구절로 연결 보기">연결 보기</button>
      <button type="button" onClick={() => { onGraph(pick.text, pick.anchor); getSelection()?.removeAllRanges(); setPick(null); }}>관계 그래프</button>
      {onTrace && <button type="button" onClick={() => { onTrace(pick.text, pick.anchor); getSelection()?.removeAllRanges(); setPick(null); }}>TC 추적</button>}
      <button type="button" title={linking ? '먼저 고른 구절과 잇고 이유를 적기' : '이 구절을 다른 구절과 잇기 시작'} onClick={() => { onLink(pick.text, pick.anchor); getSelection()?.removeAllRanges(); setPick(null); }} data-ui-id="safe-room.main.link" data-ui-info="고른 구절을 다른 구절과 이유를 적어 잇기">{linking ? '여기에 잇기' : '잇기'}</button>
    </div>}
  </div>;
}
function QuickSwitcher({ notes, onClose, onOpen }: { notes: NoteSummary[]; onClose: () => void; onOpen: (path: string, newTab: boolean) => void }) {
  const [q, setQ] = useState('');
  const [pick, setPick] = useState(0);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = notes.filter(n => words.every(w => (n.path + ' ' + n.title).toLowerCase().includes(w))).slice(0, 50);
  return <Modal title="빠른 열기" onClose={onClose} className="sr-switcher">
    <input autoFocus value={q} placeholder="파일 이름·제목·경로" onChange={e => { setQ(e.target.value); setPick(0); }}
      onKeyDown={e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setPick(p => Math.min(p + 1, found.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setPick(p => Math.max(p - 1, 0)); }
        else if (e.key === 'Enter' && found[pick]) onOpen(found[pick]!.path, e.ctrlKey || e.metaKey);
      }}/>
    <ul>{found.map((n, i) => <li key={n.path} aria-selected={i === pick} onMouseEnter={() => setPick(i)} onClick={e => onOpen(n.path, e.ctrlKey || e.metaKey)}>
      <span>{n.title}</span><small>{n.path}</small></li>)}</ul>
    {!found.length && <p className="sr-muted">맞는 문서가 없습니다.</p>}
  </Modal>;
}

const legacyKey = 'safe-room.rejected.v1';
const rejectedKey = 'safe-room.rejected.v2';
type Pair = [string, string] | [string, string, Penalty];
function readRejected(): Pair[] {
  const saved = localStorage.getItem(rejectedKey);
  const data: unknown = JSON.parse(saved ?? localStorage.getItem(legacyKey) ?? '[]');
  if (!Array.isArray(data) || data.length > 500 || data.some(pair =>
    !Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string' ||
    !(pair.length === 2 || (saved !== null && pair.length === 3 && typeof pair[2]?.label === 'string'
      && typeof pair[2]?.proof === 'string' && /^[a-f0-9]{64}$/.test(pair[2].proof))))) {
    throw new Error('숨김 기록 형식 오류');
  }
  return data;
}

function updatePair(path: string, other: string, hide: boolean, penalty?: Penalty) {
  const pairs = readRejected().filter(([a,b]) => !(a === path && b === other || b === path && a === other));
  if (hide) {
    if (pairs.length >= 500) throw Error('숨김 기록 500건이 찼습니다. 기존 숨김을 취소해 주세요.');
    pairs.push(penalty ? [path, other, penalty] : [path, other]);
  }
  localStorage.setItem(rejectedKey, JSON.stringify(pairs));
}

function ScoreDialog({ paths, reasons, onChange, onClose }: {
  paths: string[]; reasons: ReasonLink[]; onChange: () => void; onClose: () => void;
}) {
  const [path, choose] = useState(paths[0] ?? '');
  const [items, setItems] = useState<Suggestion[]>([]);
  const [hidden, setHidden] = useState<Feedback[]>([]);
  const [message, notify] = useState('');
  const [revision, reload] = useState(0);
  useEffect(() => {
    if (!path) return;
    let active = true;
    setItems([]);
    setHidden([]);
    notify('후보를 확인하는 중입니다.');
    try {
      const rejected = readRejected().filter(([a,b]) => a === path || b === path)
        .map(([a,b,penalty]) => ({ path: a === path ? b : a, penalty }));
      setHidden(rejected);
      api.suggestions(path, rejected).then(result => {
        if (!active) return;
        setItems(result.items.filter(s => !reasons.some(r =>
          (r.from.path === path && r.to.path === s.to.path) || (r.to.path === path && r.from.path === s.to.path))));
        notify('');
      }, e => { if (active) notify(e.message); });
    } catch { notify('숨김 기록을 읽지 못했습니다.'); }
    return () => { active = false; };
  }, [path, revision, reasons]);
  function apply(other: string, penalty?: Penalty) {
    try {
      updatePair(path, other, !!penalty, penalty);
      onChange();
      reload(n => n + 1);
    } catch (e) { notify((e as Error).message); }
  }
  return <Modal title="최근 문서 채점" onClose={onClose} className="sr-score-dialog">
    {!paths.length ? <p>문서를 열면 최근 목록에 표시됩니다.</p> : <>
      <label>최근 문서<select value={path} onChange={e => choose(e.target.value)}>
        {paths.map(p => <option key={p} value={p}>{p}</option>)}
      </select></label>
      <p>무관한 단서를 고르면 이 쌍을 숨기고 같은 단서를 가진 후보에 −1점을 적용합니다. 이 브라우저에 저장됩니다.</p>
      {message && <p role="status">{message}</p>}
      {!message && !items.length && <p>채점할 후보가 없습니다.</p>}
      {items.map(s => <article key={s.to.path}>
        <strong>{s.to.path} · {s.score}점</strong>
        <p>{s.from.quote} ↔ {s.to.quote}</p>
        {s.options.map(option => <button key={option.proof} onClick={() => apply(s.to.path, option)}>
          {option.label} 감점하고 숨기기</button>)}
      </article>)}
      {hidden.map(item => <p key={item.path}>{item.path} · {item.penalty?.label ?? '숨김'}
        <button onClick={() => apply(item.path)}>{item.penalty ? '숨김·감점 취소' : '숨김 취소'}</button></p>)}
    </>}
  </Modal>;
}

function Suggestions({ path, notes, reasons, disabled, join }: {
  path: string; notes: NoteSummary[]; reasons: ReasonLink[]; disabled: boolean; join: (item: Suggestion) => void;
}) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [revision, setRevision] = useState(0);
  const [hidden, setHidden] = useState<Feedback[]>([]);
  const [applied, setApplied] = useState<string[] | null>(null);
  const [total, setTotal] = useState(0);
  const [warning, setWarning] = useState('');
  function change(other: string, hide: boolean) {
    try {
      updatePair(path, other, hide);
      setWarning('');
      setRevision(r => r + 1);
    } catch { setWarning('브라우저 숨김 기록을 저장하지 못했습니다.'); }
  }
  useEffect(() => {
    const sync = (e: StorageEvent) => { if (!e.key || e.key === rejectedKey || e.key === legacyKey) setRevision(r => r + 1); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const [status, setStatus] = useState('');
  useEffect(() => {
    let active = true;
    setStatus('연결 후보를 찾는 중');
    setItems([]);
    setApplied(null);
    let rejected: Feedback[] = [];
    try {
      const pairs = readRejected();
      rejected = pairs.filter(([a,b]) => path === a || path === b)
        .map(([a,b,penalty]) => ({ path: a === path ? b : a, penalty }));
      setTotal(pairs.length);
      setWarning('');
    }
    catch { setWarning('브라우저 숨김 기록을 읽지 못해 제외했습니다.'); }
    setHidden(rejected);
    api.suggestions(path, rejected).then(results => {
      if (!active) return;
      setItems(results.items);
      setApplied(results.active);
      setStatus('');
    }, error => { if (active) setStatus((error as Error).message); });
    return () => { active = false; };
  }, [path, notes, revision]);
  const available = items.filter(s => !reasons.some(r =>
    (r.from.path === path && r.to.path === s.to.path) || (r.to.path === path && r.from.path === s.to.path)));
  return <section {...ui('safe-room.right.suggestions', '공통 식별자·태그·제목 표현으로 찾은 문서')}>
    <h3>연결 후보 <span>{available.length}</span></h3>
    {warning && <p role="alert">{warning}</p>}
    {(total > 0 || warning) && <button type="button" onClick={() => {
      if (!window.confirm('이 브라우저에 저장한 모든 문서의 숨김과 감점 기록을 지울까요?')) return;
      try { localStorage.removeItem(legacyKey); localStorage.removeItem(rejectedKey); setRevision(r => r + 1); }
      catch { setWarning('숨김 기록을 지우지 못했습니다.'); }
    }}>전체 숨김·감점 초기화 ({total})</button>}
    {!!hidden.length && <details>
      <summary>숨긴 문서와 감점 내역 ({hidden.length})</summary>
      {hidden.map(({path: other, penalty}) => <p key={other}>{other}
        <small>{!penalty ? '숨김만 적용' : penalty.label + ' · ' + (applied === null ? '확인 중 또는 확인 불가'
          : applied.includes(other) ? '감점 적용 중' : '감점 중지 · 근거 변경, 문서 없음 또는 이미 연결됨')}</small>
        <button type="button" onClick={() => change(other, false)}>{penalty ? '숨김·감점 취소' : '숨김 취소'}</button>
      </p>)}
    </details>}
    {!available.length && <small>{status || '식별자·태그·제목에서 찾은 새 후보가 없습니다.'}</small>}
    {available.map(s => {
      const other = notes.find(n => n.path === s.to.path);
      return <article className="sr-conn-item" key={s.to.path}>
        <a href="#" data-note={s.to.path} title={s.to.path}>{other?.title ?? s.to.path}</a>
        <small>{other && labels[other.classification.category]} · 공통 {s.reasons.join(' · ')}</small>
        <small>{s.score}점 · 승인·감점 보정 {s.adjustment > 0 ? '+' : ''}{s.adjustment}점</small>
        <p className="sr-excerpt">{s.to.quote}</p>
        <div className="sr-candidate-actions">
          <button type="button" className="sr-open" disabled={disabled} onClick={() => join(s)}>두 구절 확인하고 잇기</button>
          <button type="button" className="sr-open" title="이 쌍만 숨기기 · 다른 후보 점수는 유지됩니다"
            onClick={() => change(s.to.path, true)}>숨기기</button>
        </div>
      </article>;
    })}
  </section>;
}

function CommitDialog({ files, onClose, onCommit }: { files: SyncStatus['files']; onClose: () => void; onCommit: (message: string, paths: string[]) => void }) {
  const [skip, setSkip] = useState<ReadonlySet<string>>(new Set());
  const chosen = files.filter(f => !skip.has(f.path)).map(f => f.path);
  const [text, setText] = useState('docs: Safe-room에서 문서 갱신');
  return <Modal title="문서 커밋" onClose={onClose}>
    <p className="sr-muted">고른 문서만 커밋합니다. 푸시하면 저장소를 보는 사람 모두가 읽을 수 있습니다. 다른 코드 변경과 스테이징은 섞이지 않습니다.</p>
    <ul className="sr-commit-files">{files.map(f => <li key={f.path}><label><input type="checkbox" checked={!skip.has(f.path)} onChange={() => setSkip(old => { const next = new Set(old); if (!next.delete(f.path)) next.add(f.path); return next; })}/><span>{f.state}</span>{f.from && f.from + ' → '}{f.path}</label></li>)}</ul>
    <label className="sr-field">커밋 메시지<input value={text} onChange={e => setText(e.target.value)}/></label>
    <div className="sr-modal-actions"><button type="button" disabled={!text.trim() || !chosen.length} onClick={() => onCommit(text, chosen)}>{chosen.length}개 커밋</button></div>
  </Modal>;
}
