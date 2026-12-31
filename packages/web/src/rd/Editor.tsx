import { Header } from './Header.tsx';
import { Sidebar } from './Sidebar.tsx';
import { numberedNode } from './naming.ts';
import { FileDialog } from './FileDialog.tsx';
import { filenameStem, prepareOutput } from './outputName.ts';
import type { OutputFormat, OutputKind } from './outputName.ts';
import { FrameCaption } from './FrameCaption.tsx';
import { captionZoneFrame } from './captionZone.ts';
import { CodeView } from './CodeView.tsx';
import { Help } from './Help.tsx';
import { FeatureHome } from '../help/FeatureHome.tsx';
import { QaCode } from './QaCode.tsx';
import { reproductionPage } from './qaCompare.ts';
import { intentRecord } from '@wonderwall1995/control-tower-rd';
import type { CanvasMode } from './CodeView.tsx';
import { deepPick, HIT_TOLERANCE, hitNodes } from './hit.ts';
import { snapMove, snapResize, unionBox } from './snap.ts';
import type { Box, Guide } from './snap.ts';
import { absoluteNode, adoptNodes, frameAt, frameOf, placeNode, reparentNode } from './frames.ts';
import { DEFAULT_TOOL, QuickTools } from './QuickTools.tsx';
import type { EditorTool } from './QuickTools.tsx';
import { createAddonNode, createFreehandNode, createLineNode, marqueeSelection, SHAPE_ADDONS, snapAngle } from './drawing.ts';
import type { FreehandKind, Point, ShapeAddon } from './drawing.ts';
import { CLIPBOARD_MIME, decodeObjects, encodeObjects, isTextTarget, moveNodes, pasteNodes, patchNode, resizeNode, toggleSelection } from './objectActions.ts';
import type { Corner } from './objectActions.ts';
import type { ClipboardEvent as ReactClipboardEvent } from 'react';
import { useWorkspace } from './useWorkspace.ts';
import { useRightWidth } from '../rightSidebar.tsx';
import { boundFrame, ZOOM_OPTIONS } from './workspace.ts';
import { ui, FIELD_IDS, SHADOW_IDS } from './ui.ts';
import type { UiId } from './ui.ts';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { commit, createDocument, createFrame, nodeBounds, createHistory, createNode, createPage, createPathNode, frameFilename, PATH_POINT_LIMIT, parseDocument, pathToSvg, redo, renderFrameSvg, renderPageSvg, serializeDocument, undo, validateDocument, WORKSPACE } from '@wonderwall1995/control-tower-rd/core';
import type { DesignDocument, DesignFrame, DesignNode, DesignPage, History, PathPoint } from '@wonderwall1995/control-tower-rd/core';
import { createPng, downloadFile, createDocumentOutput } from './download.ts';
import rdLogo from '../assets/logos/rd.png';
import { recordRun } from '../runs.ts';
import { toast } from '../toast';
interface PenDraft {
    pageId: string;
    points: PathPoint[];
    dragging: boolean;
    closing: boolean;
    startX: number;
    startY: number;
    cursor: { x: number; y: number } | null;
}
/** 펜 점을 닫기 위해 첫 점에 붙는 화면 거리(px). */
const PEN_CLOSE_DISTANCE = 8;
export interface RustyDesignEditorProps {
    initialDocument?: DesignDocument;
    onChange?: (document: DesignDocument) => void;
    storageKey?: string;
    /** 도형 메뉴의 기타 도형. 기본은 SHAPE_ADDONS이며 호스트가 바꾸거나 추가할 수 있다. */
    shapeAddons?: ShapeAddon[];
}
function Field({ label, value, uiId, uiInstance, onChange, type = 'text', min, max, step }: {
    label: string;
    uiId: UiId;
    uiInstance?: string;
    value: string | number;
    onChange: (value: string) => void;
    type?: string;
    min?: number;
    max?: number;
    step?: number;
}) {
    const [draft, setDraft] = useState(String(value));
    useEffect(() => { setDraft(String(value)); }, [value]);
    return <label {...ui(uiId, uiInstance)} className="rd-field"><span>{label}</span><input aria-label={label} type={type} value={draft} min={min} max={max} step={step} onChange={event => setDraft(event.target.value)} onBlur={() => {
            if (draft !== String(value)) {
                onChange(draft);
                setDraft(String(value));
            }
        }} onKeyDown={event => {
            if (event.key === 'Enter')
                event.currentTarget.blur();
        }}/></label>;
}
export function RustyDesignEditor({ initialDocument, onChange, storageKey, shapeAddons = SHAPE_ADDONS }: RustyDesignEditorProps) {
    const unreadableSave = useRef(false);
    const [leftClosed, setLeftClosed] = useState(false);
    const [history, setHistory] = useState<History>(() => {
        if (initialDocument)
            return createHistory(initialDocument);
        if (storageKey) {
            try {
                const saved = localStorage.getItem(storageKey);
                if (saved)
                    return createHistory(parseDocument(saved));
            }
            catch {
                /* 읽을 수 없는 자동 저장(손상·다른 버전)은 새 문서로 덮어쓰기 전에 별도 키에 보관한다. */
                try {
                    const saved = localStorage.getItem(storageKey);
                    if (saved) { localStorage.setItem(storageKey + ':unreadable', saved); unreadableSave.current = true; }
                }
                catch { /* 보관 공간이 없으면 알림만 표시한다. */ unreadableSave.current = true; }
            }
        }
        return createHistory(createDocument());
    });
    const doc = history.present;
    const [pageId, setPageId] = useState(doc.pages[0]?.id ?? '');
    const page = doc.pages.find(page => page.id === pageId) ?? doc.pages[0]!;
    const [selection, setSelection] = useState<string[]>([]);
    const [tool, setTool] = useState<EditorTool>(DEFAULT_TOOL);
    const [spaceHand, setSpaceHand] = useState(false);
    const activeTool = spaceHand ? 'hand' : tool;
    useEffect(() => {
        const release = (event: KeyboardEvent) => { if (event.code === 'Space') setSpaceHand(false); };
        const blur = () => setSpaceHand(false);
        window.addEventListener('keyup', release);
        window.addEventListener('blur', blur);
        return () => { window.removeEventListener('keyup', release); window.removeEventListener('blur', blur); };
    }, []);
    const freehand = useRef<{ kind: FreehandKind; pageId: string; trail: Point[]; straight: boolean } | null>(null);
    const [freehandView, setFreehandView] = useState<{ kind: FreehandKind; trail: Point[] } | null>(null);
    const marquee = useRef<{ start: Point; end: Point; base: string[]; additive: boolean } | null>(null);
    const [marqueeView, setMarqueeView] = useState<{ start: Point; end: Point } | null>(null);
    const pen = useRef<PenDraft | null>(null);
    const [penView, setPenView] = useState<PenDraft | null>(null);
    const syncPen = (next: PenDraft | null) => { pen.current = next; setPenView(next); };
    /** 그리기 중 객체(페이지 좌표)와 시작점 아래 프레임. 프레임이 있으면 그 소속으로 만든다. */
    const creation = useRef<{ tool: EditorTool; node: DesignNode; frame: DesignFrame | undefined; startX: number; startY: number; bounds: { minX: number; minY: number; maxX: number; maxY: number }; pageId: string; base: DesignDocument; zoom: number; moved: boolean } | null>(null);
    const selectedNodes = page.nodes.filter(node => selection.includes(node.id));
    const selected = selectedNodes.length === 1 ? selectedNodes[0] : undefined;
    const [frameId, setFrameId] = useState<string | null>(null);
    /** 이름표를 보여 줄 프레임: 포인터가 그 프레임 좌측 상단 근처에 있을 때만. */
    const [captionFrame, setCaptionFrame] = useState<string | null>(null);
    // control-tower home (REQ-0022): the RD picture until the user starts; the RUSTY-DESIGN header brings it back.
    const [home, setHome] = useState(true);
    // The picture opens Help first (REQ-0085); designing starts from the Help button.
    const [homeClicks, setHomeClicks] = useState(0);
    /** 이젤 = 디자인 편집, 코드 = 프레임을 SVG·XML 코드로 읽는 화면. 세션 상태. */
    const [mode, setMode] = useState<CanvasMode>('design');
    /** Header 버튼(REQ-0085): QA (Code) = 캡처 이력과 Golden 대조, Design = 편집기 전체. */
    const [section, setSection] = useState<'qa' | 'design'>('design');
    const editing = !home && section === 'design';
    /** 출력·속성 대상 프레임: 선택한 객체의 프레임, 직접 고른 프레임, 첫 프레임 순. */
    const activeFrame = (selected && frameOf(page, selected)) ?? page.frames.find(frame => frame.id === frameId) ?? page.frames[0];
    const workspace = useWorkspace({ id: page.id, focus: page.frames[0] ?? { x: 0, y: 0 } });
    const { zoom } = workspace.view;
    // The same right width as Safe-room and the other tabs (REQ-0024); RD has no resize handles (REQ-0085).
    const rightWidth = useRightWidth();
    /** 페이지 좌표로 본 제한된 작업공간. 그리기는 이 안에서만 한다. */
    const bounds = { minX: 0, minY: 0, maxX: WORKSPACE.width, maxY: WORKSPACE.height };
    const inBounds = (point: Point): Point => ({ x: Math.max(bounds.minX, Math.min(bounds.maxX, point.x)), y: Math.max(bounds.minY, Math.min(bounds.maxY, point.y)) });
    const [notice, setNotice] = useState(() => unreadableSave.current ? `자동 저장을 읽을 수 없어 새 문서로 시작했습니다. 이전 내용은 "${storageKey ?? ''}:unreadable" 키에 보관했습니다.` : ''), [busy, setBusy] = useState(false);
    const [fileAction, setFileAction] = useState<OutputKind | null>(null);
    const [contextMenu, setContextMenu] = useState<{
        x: number;
        y: number;
        ids: string[];
    } | null>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null), stage = useRef<HTMLDivElement>(null);
    const clipboardSession = useRef<{
        payload: string;
        count: number;
    }>({ payload: '', count: 0 });
    const drag = useRef<{
        startX: number;
        startY: number;
        id: string;
        ids: string[];
        corner: Corner;
        mode: 'move' | 'resize' | 'frame';
        base: DesignDocument;
        moved: boolean;
        /** 손 Ctrl+클릭을 끌지 않고 놓으면 선택할 다음(한 단계 위) 객체. */
        cycle?: string;
        /** 마지막 포인터의 페이지 좌표. 이동을 놓은 곳의 프레임이 새 소속이 된다. */
        pointer: Point;
    } | null>(null);
    const [preview, setPreview] = useState<DesignDocument | null>(null);
    /** 끌기 중 스마트 가이드(정렬선·간격). */
    const [guides, setGuides] = useState<Guide[]>([]);
    const previewRef = useRef<DesignDocument | null>(null);
    const visible = preview ?? doc, visiblePage = visible.pages.find(item => item.id === page.id) ?? page;
    const visibleSelectedNodes = visiblePage.nodes.filter(node => selection.includes(node.id));
    useEffect(() => { if (contextMenu) {
        const target = menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
        (target ?? menuRef.current)?.focus();
    } }, [contextMenu]);
    useEffect(() => {
        onChange?.(doc);
        if (storageKey) {
            try {
                localStorage.setItem(storageKey, serializeDocument(doc));
            }
            catch {
                setNotice('자동 저장 공간이 부족합니다. 원본을 파일로 저장하세요.');
            }
        }
    }, [doc, onChange, storageKey]);
    const apply = (next: DesignDocument): boolean => { try {
        const checked = validateDocument(next);
        setHistory(value => commit(value, checked));
        setNotice('');
        return true;
    }
    catch (error) {
        setNotice(error instanceof Error ? error.message : '변경할 수 없습니다.');
        return false;
    } };
    const updatePage = (patch: Partial<DesignPage>) => apply({ ...doc, pages: doc.pages.map(item => item.id === page.id ? { ...item, ...patch } : item) });
    /** Home picture click: add a new frame right of the page's rightmost frame and open the design canvas on it. */
    const startFromHome = () => {
        const names = new Set(page.frames.map(frame => frame.name));
        let number = 1;
        while (names.has('프레임 ' + number)) number++;
        const base = createFrame('프레임 ' + number);
        const last = page.frames.reduce<DesignFrame | undefined>((right, frame) => !right || frame.x + frame.width > right.x + right.width ? frame : right, undefined);
        const frame = last ? { ...base, ...boundFrame({ x: last.x + last.width + 80, y: last.y }, base, WORKSPACE) } : base;
        if (updatePage({ frames: [...page.frames, frame] })) {
            setFrameId(frame.id); setSelection([]); setMode('design'); setSection('design'); setHome(false);
            workspace.recenter({ x: frame.x, y: frame.y });
        }
    };
    /** QA (Code)에서 고른 두 화면을 새 페이지에 다시 그리고 다른 객체를 선택해 보여 준다. */
    const reproduce = (...args: Parameters<typeof reproductionPage>) => {
        const made = reproductionPage(...args);
        if (!apply({ ...doc, pages: [...doc.pages, made.page] })) {
            toast.error('Design에 넣지 못했습니다. 페이지 수(30)나 문서 크기(5MB) 한도를 확인하세요.');
            return;
        }
        setPageId(made.page.id); setFrameId(made.frameId); setSelection(made.problems); setMode('design'); setSection('design');
    };
    const updateFrame = (id: string, patch: Partial<DesignFrame>) => updatePage({ frames: page.frames.map(frame => frame.id === id ? { ...frame, ...patch } : frame) });
    const removePage = (id: string) => {
        if (doc.pages.length <= 1) { setNotice('문서에는 페이지가 하나 이상 있어야 합니다.'); return; }
        const target = doc.pages.find(item => item.id === id);
        if (!target) return;
        if (target.nodes.length && !window.confirm('페이지 "' + target.name + '"과 안의 프레임·객체를 삭제할까요?')) return;
        const pages = doc.pages.filter(item => item.id !== id);
        if (apply({ ...doc, pages }) && page.id === id) { setPageId(pages[Math.min(doc.pages.indexOf(target), pages.length - 1)]!.id); setSelection([]); setFrameId(null); }
    };
    const removeFrame = (frame: DesignFrame) => {
        if (page.frames.length <= 1) { setNotice('페이지에는 프레임이 하나 이상 있어야 합니다.'); return; }
        const count = page.nodes.filter(node => node.frameId === frame.id).length;
        if (count && !window.confirm('프레임 "' + frame.name + '"과 안의 객체 ' + count + '개를 삭제할까요?')) return;
        if (updatePage({ frames: page.frames.filter(item => item.id !== frame.id), nodes: page.nodes.filter(node => node.frameId !== frame.id) })) { setFrameId(null); setSelection([]); }
    };
    const updateNode = (patch: Partial<DesignNode>) => updatePage({ nodes: page.nodes.map(node => node.id === selected?.id ? patchNode(node, patch) : node) });
    const finishPen = (closed: boolean, returnToSelect: boolean) => {
        const draft = pen.current;
        syncPen(null);
        const target = draft && doc.pages.find(item => item.id === draft.pageId);
        if (!draft || !target || draft.points.length < 2)
            return;
        if (target.nodes.length >= 500) { setNotice('페이지당 요소는 500개 이하여야 합니다.'); return; }
        const node = placeNode(numberedNode(createPathNode(draft.points, closed), target.nodes, '펜'), frameAt(target, draft.points[0]!));
        if (apply({ ...doc, pages: doc.pages.map(item => item.id === draft.pageId ? { ...item, nodes: [...item.nodes, node] } : item) })) {
            setSelection([node.id]);
            if (returnToSelect)
                setTool(DEFAULT_TOOL);
        }
    };
    useEffect(() => { if (tool !== 'pen' && pen.current) finishPen(false, false); }, [tool]);
    useEffect(() => { if (pen.current && pen.current.pageId !== page.id) syncPen(null); setFrameId(null); }, [page.id]);
    const selectNode = (id: string, additive: boolean) => setSelection(ids => toggleSelection(ids, id, additive));
    const removeIds = (ids: string[]) => { if (ids.length && updatePage({ nodes: page.nodes.filter(node => !ids.includes(node.id)) })) {
        setSelection(current => current.filter(id => !ids.includes(id)));
        setContextMenu(null);
        stage.current?.focus({ preventScroll: true });
    } };
    const remove = () => removeIds(selectedNodes.map(node => node.id));
    const duplicate = () => { if (!selectedNodes.length)
        return; const nodes = pasteNodes(selectedNodes, 16).map(node => ({ ...node, name: node.name + ' 복사' })); if (updatePage({ nodes: [...page.nodes, ...nodes] }))
        setSelection(nodes.map(node => node.id)); };
    const undoEdit = () => { previewRef.current = null; setPreview(null); setContextMenu(null); setHistory(undo); };
    const redoEdit = () => { previewRef.current = null; setPreview(null); setContextMenu(null); setHistory(redo); };
    const keydown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        // 코드 화면은 읽기 전용이다. 도구 단축키·삭제·이동이 보이지 않는 캔버스에 적용되지 않게 한다.
        if (!editing || mode !== 'design' || isTextTarget(event.target) || event.nativeEvent.isComposing)
            return;
        if (pen.current && event.key === 'Enter') {
            event.preventDefault();
            finishPen(false, true);
            return;
        }
        if (pen.current && (event.key === 'Backspace' || event.key === 'Delete')) {
            event.preventDefault();
            const points = pen.current.points.slice(0, -1);
            syncPen(points.length ? { ...pen.current, points, dragging: false, closing: false } : null);
            return;
        }
        if (event.key === 'Escape') {
            syncPen(null);
            cancelObject();
            workspace.cancel();
            setTool(DEFAULT_TOOL);
            setSpaceHand(false);
            setContextMenu(null);
            setSelection([]);
            return;
        }
        if (event.code === 'Space' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            if (event.target instanceof Element && event.target.closest('button')) return;
            if (!drag.current && !creation.current && !pen.current?.dragging && !freehand.current && !marquee.current) { event.preventDefault(); setSpaceHand(true); }
            return;
        }
        if (!event.ctrlKey && !event.metaKey && !event.altKey && !drag.current && !creation.current && !pen.current?.dragging && !freehand.current && !marquee.current) {
            const shortcuts: Record<string, EditorTool> = event.shiftKey ? { p: 'pencil' } : { v: 'select', h: 'hand', b: 'brush', l: 'line', r: 'rectangle', o: 'ellipse', t: 'text', p: 'pen' };
            const nextTool = shortcuts[event.key.toLowerCase()];
            if (nextTool) { event.preventDefault(); setTool(nextTool); return; }
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
            event.preventDefault();
            if (event.shiftKey)
                redoEdit();
            else
                undoEdit();
        }
        else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
            event.preventDefault();
            duplicate();
        }
        else if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            remove();
        }
        else if (selectedNodes.length && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
            event.preventDefault();
            const step = event.shiftKey ? 10 : 1;
            updatePage({ nodes: moveNodes(page.nodes, selectedNodes.map(node => node.id), (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0), (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0)) });
        }
    };
    const copyObjects = (event: ReactClipboardEvent<HTMLDivElement>, operation: 'copy' | 'cut') => {
        if (isTextTarget(event.target) || !selectedNodes.length)
            return;
        event.preventDefault();
        event.stopPropagation();
        try {
            const payload = encodeObjects(selectedNodes, operation);
            event.clipboardData.setData('text/plain', payload);
            try {
                event.clipboardData.setData(CLIPBOARD_MIME, payload);
            }
            catch { /* 일반 텍스트 형식으로도 전달한다. */ }
            clipboardSession.current = { payload, count: 0 };
            if (operation === 'cut')
                remove();
        }
        catch {
            setNotice('객체를 클립보드에 복사할 수 없습니다.');
        }
    };
    const pasteObjects = (event: ReactClipboardEvent<HTMLDivElement>) => {
        if (isTextTarget(event.target))
            return;
        const payload = event.clipboardData.getData(CLIPBOARD_MIME) || event.clipboardData.getData('text/plain');
        if (!payload)
            return;
        try {
            const decoded = decodeObjects(payload);
            if (!decoded)
                return;
            event.preventDefault();
            event.stopPropagation();
            const count = clipboardSession.current.payload === payload ? clipboardSession.current.count : 0;
            const offset = (count + (decoded.operation === 'cut' ? 0 : 1)) * 16;
            const nodes = adoptNodes(page, pasteNodes(decoded.nodes, offset), activeFrame);
            if (updatePage({ nodes: [...page.nodes, ...nodes] })) {
                setSelection(nodes.map(node => node.id));
                clipboardSession.current = { payload, count: count + 1 };
                stage.current?.focus({ preventScroll: true });
            }
        }
        catch (error) {
            event.preventDefault();
            setNotice(error instanceof Error ? error.message : '붙여넣기 실패');
        }
    };
    const addonFor = (value: EditorTool) => value.startsWith('addon:') ? shapeAddons.find(addon => 'addon:' + addon.id === value) : undefined;
    /**
     * 누른 자리의 프레임 이름표. 이름표는 포인터가 근처에 와야 보이므로, 보이기 전에 바로 눌러도(빠른 이동 직후)
     * 이름표 영역 안이고 이름표 상자 위라면 그 이름표로 본다.
     */
    const captionAt = (event: ReactPointerEvent<HTMLDivElement>): HTMLElement | null => {
        const direct = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-ui-id="rd.canvas.caption"]') : null;
        if (direct || !stage.current)
            return direct;
        const near = captionZoneFrame(visiblePage.frames, pagePoint(event), zoom);
        const element = near ? stage.current.querySelector<HTMLElement>('[data-ui-id="rd.canvas.caption"][data-frame-id="' + CSS.escape(near) + '"]') : null;
        const rect = element?.getBoundingClientRect();
        return rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom ? element! : null;
    };
    const begin = (event: ReactPointerEvent<HTMLDivElement>) => {
        // 프레임 이름표는 어떤 도구에서도 객체보다 먼저 집힌다(뷰포트가 프레임 이동으로 처리).
        if (event.button !== 0 || spaceHand || captionAt(event))
            return;
        if (activeTool === 'pen') {
            penDown(event);
            return;
        }
        if (activeTool === 'pencil' || activeTool === 'brush') {
            event.preventDefault(); event.stopPropagation(); stage.current?.focus({ preventScroll: true }); setContextMenu(null);
            if (page.nodes.length >= 500) { setNotice('페이지당 요소는 500개 이하여야 합니다.'); return; }
            const point = pagePoint(event);
            freehand.current = { kind: activeTool, pageId: page.id, trail: [point], straight: event.shiftKey };
            setFreehandView({ kind: activeTool, trail: [point] });
            event.currentTarget.setPointerCapture(event.pointerId);
            return;
        }
        if (activeTool !== 'select' && activeTool !== 'hand') {
            if (page.nodes.length >= 500) { setNotice('페이지당 요소는 500개 이하여야 합니다.'); event.stopPropagation(); return; }
            event.preventDefault(); event.stopPropagation(); stage.current?.focus({ preventScroll: true }); setContextMenu(null);
            const start = pagePoint(event);
            const x = Math.round(Math.min(bounds.maxX - 1, start.x)), y = Math.round(Math.min(bounds.maxY - 1, start.y));
            const addon = addonFor(activeTool);
            let node: DesignNode;
            if (activeTool === 'line')
                node = createLineNode({ x, y }, { x: Math.min(bounds.maxX, x + 200), y });
            else if (addon)
                node = createAddonNode(addon, x, y, Math.max(1, Math.min(160, bounds.maxX - x)), Math.max(1, Math.min(160, bounds.maxY - y)));
            else if (activeTool === 'rectangle' || activeTool === 'ellipse' || activeTool === 'text') {
                node = createNode(activeTool);
                node.x = x; node.y = y;
                node.width = Math.min(node.width, bounds.maxX - node.x); node.height = Math.min(node.height, bounds.maxY - node.y);
            }
            else
                return;
            creation.current = { tool: activeTool, node, frame: frameAt(page, start), startX: event.clientX, startY: event.clientY, bounds, pageId: page.id, base: doc, zoom, moved: false };
            setSelection([]);
            event.currentTarget.setPointerCapture(event.pointerId);
            return;
        }
        const target = event.target as Element, handle = target.closest('[data-resize]');
        // 객체는 모양과 윤곽 주변 여유(화면 HIT_TOLERANCE px)로 집는다. 손 도구 Ctrl/Cmd는 겹친 객체 중 가장 아래부터 집는다.
        const deep = activeTool === 'hand' && !handle && (event.ctrlKey || event.metaKey);
        const hits = handle ? [] : hitNodes(page, pagePoint(event), Math.max(HIT_TOLERANCE / zoom, 5));
        // Ctrl을 누른 순간에는 이미 집은 아래 객체를 유지해 끌 수 있게 하고, 끌지 않고 놓으면 한 단계 위로 넘어간다.
        const held = deep && selection.length === 1 ? hits.find(node => node.id === selection[0]) : undefined;
        const id = handle?.getAttribute('data-resize') ?? (held ?? (deep ? hits[0] : hits.at(-1)))?.id;
        const cycle = held ? deepPick(hits, selection)?.id : undefined;
        if (!id) {
            if (!event.ctrlKey && !event.metaKey && !event.shiftKey)
                setSelection([]);
            return;
        }
        event.stopPropagation();
        event.preventDefault();
        stage.current?.focus({ preventScroll: true });
        setContextMenu(null);
        // 다중 선택 추가·해제: 손은 Shift(Ctrl은 아래 객체 집기), 커서는 Ctrl/Cmd.
        if (!handle && (activeTool === 'hand' ? event.shiftKey : event.ctrlKey || event.metaKey)) {
            selectNode(id, true);
            return;
        }
        const ids = !deep && selection.includes(id) ? selectedNodes.map(node => node.id) : [id];
        setSelection(ids);
        const corner = (handle?.getAttribute('data-corner') ?? 'se') as Corner;
        drag.current = { startX: event.clientX, startY: event.clientY, id, ids, corner, mode: handle ? 'resize' : 'move', base: doc, moved: false, pointer: pagePoint(event), ...(cycle ? { cycle } : {}) };
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    /** 포인터의 페이지 좌표. 페이지 밖이어도 작업공간 안으로만 제한한다. */
    const pagePoint = (event: { clientX: number; clientY: number }): Point => {
        const rect = stage.current!.getBoundingClientRect();
        return inBounds({ x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom });
    };
    const penDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        event.preventDefault(); event.stopPropagation(); stage.current?.focus({ preventScroll: true }); setContextMenu(null);
        const draft: PenDraft = pen.current?.pageId === page.id ? pen.current : { pageId: page.id, points: [], dragging: false, closing: false, startX: 0, startY: 0, cursor: null };
        if (!draft.points.length && page.nodes.length >= 500) { setNotice('페이지당 요소는 500개 이하여야 합니다.'); return; }
        const first = draft.points[0], last = draft.points.at(-1);
        let point = pagePoint(event);
        event.currentTarget.setPointerCapture(event.pointerId);
        if (first && draft.points.length >= 2 && Math.hypot(point.x - first.x, point.y - first.y) * zoom <= PEN_CLOSE_DISTANCE) {
            syncPen({ ...draft, closing: true, dragging: false });
            return;
        }
        if (draft.points.length >= PATH_POINT_LIMIT) { setNotice('경로의 점은 ' + PATH_POINT_LIMIT + '개 이하여야 합니다.'); return; }
        if (event.shiftKey && last)
            point = snapAngle(last, point);
        point = inBounds(point);
        setSelection([]);
        syncPen({ ...draft, points: [...draft.points, { x: point.x, y: point.y, inX: point.x, inY: point.y, outX: point.x, outY: point.y }], dragging: true, closing: false, startX: event.clientX, startY: event.clientY, cursor: point });
    };
    const penMove = (event: ReactPointerEvent<HTMLDivElement>, draft: PenDraft) => {
        const point = pagePoint(event), last = draft.points.at(-1);
        if (!last)
            return;
        if (!draft.dragging) {
            syncPen({ ...draft, cursor: event.shiftKey ? snapAngle(last, point) : point });
            return;
        }
        if (Math.hypot(event.clientX - draft.startX, event.clientY - draft.startY) <= 3)
            return;
        const opposite = inBounds({ x: 2 * last.x - point.x, y: 2 * last.y - point.y });
        const handle = { ...last, outX: point.x, outY: point.y, inX: opposite.x, inY: opposite.y };
        syncPen({ ...draft, points: [...draft.points.slice(0, -1), handle], cursor: point });
    };
    const move = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (activeTool === 'pen' && pen.current) {
            penMove(event, pen.current);
            return;
        }
        const sketch = freehand.current;
        if (sketch) {
            const point = pagePoint(event), last = sketch.trail.at(-1)!;
            if (Math.hypot(point.x - last.x, point.y - last.y) * zoom < 1)
                return;
            sketch.straight = event.shiftKey;
            sketch.trail.push(point);
            setFreehandView({ kind: sketch.kind, trail: sketch.straight ? [sketch.trail[0]!, point] : [...sketch.trail] });
            return;
        }
        const drawing = creation.current;
        if (drawing) {
            const dx = (event.clientX - drawing.startX) / drawing.zoom, dy = (event.clientY - drawing.startY) / drawing.zoom;
            drawing.moved ||= Math.hypot(dx, dy) > 3;
            if (!drawing.moved) return;
            const start = drawing.tool === 'line' ? drawing.node.path!.points[0]! : drawing.node;
            const origin = drawing.tool === 'line' ? { x: drawing.node.x + start.x, y: drawing.node.y + start.y } : { x: drawing.node.x, y: drawing.node.y };
            if (drawing.tool === 'line') {
                const limit = drawing.bounds, fit = (point: Point) => ({ x: Math.max(limit.minX, Math.min(limit.maxX, point.x)), y: Math.max(limit.minY, Math.min(limit.maxY, point.y)) });
                const raw = fit({ x: origin.x + dx, y: origin.y + dy });
                const node = { ...createLineNode(origin, fit(event.shiftKey ? snapAngle(origin, raw) : raw)), id: drawing.node.id };
                const next = { ...drawing.base, pages: drawing.base.pages.map(item => item.id === drawing.pageId ? { ...item, nodes: [...item.nodes, placeNode(node, drawing.frame)] } : item) };
                previewRef.current = next; setPreview(next);
                return;
            }
            const limit = drawing.bounds;
            let x = Math.max(limit.minX, Math.min(limit.maxX, Math.max(drawing.node.x - 8192, Math.min(drawing.node.x + 8192, drawing.node.x + dx))));
            let y = Math.max(limit.minY, Math.min(limit.maxY, Math.max(drawing.node.y - 8192, Math.min(drawing.node.y + 8192, drawing.node.y + dy))));
            if (event.shiftKey) {
                const size = Math.min(Math.max(Math.abs(x - drawing.node.x), Math.abs(y - drawing.node.y)), dx < 0 ? drawing.node.x - limit.minX : limit.maxX - drawing.node.x, dy < 0 ? drawing.node.y - limit.minY : limit.maxY - drawing.node.y);
                x = drawing.node.x + (dx < 0 ? -size : size); y = drawing.node.y + (dy < 0 ? -size : size);
            }
            const box = { x: Math.round(Math.min(drawing.node.x, x)), y: Math.round(Math.min(drawing.node.y, y)), width: Math.max(1, Math.round(Math.abs(x - drawing.node.x))), height: Math.max(1, Math.round(Math.abs(y - drawing.node.y))) };
            const addon = addonFor(drawing.tool);
            const node = addon ? { ...createAddonNode(addon, box.x, box.y, box.width, box.height), id: drawing.node.id } : { ...drawing.node, ...box };
            const next = { ...drawing.base, pages: drawing.base.pages.map(item => item.id === drawing.pageId ? { ...item, nodes: [...item.nodes, placeNode(node, drawing.frame)] } : item) };
            previewRef.current = next; setPreview(next);
            return;
        }
        const operation = drag.current;
        if (!operation)
            return;
        const dx = (event.clientX - operation.startX) / zoom, dy = (event.clientY - operation.startY) / zoom;
        operation.moved = operation.moved || Math.hypot(dx, dy) > 0.5;
        operation.pointer = pagePoint(event);
        const next = structuredClone(operation.base), targetPage = next.pages.find(item => item.id === page.id);
        if (!targetPage)
            return;
        // 스마트 가이드: 다른 객체·프레임의 가장자리·가운데와 같은 간격에 화면 HIT_TOLERANCE px 안이면 붙인다.
        const basePage = operation.base.pages.find(item => item.id === page.id)!, threshold = HIT_TOLERANCE / zoom;
        const frameBox = (frame: DesignFrame): Box => ({ left: frame.x, top: frame.y, right: frame.x + frame.width, bottom: frame.y + frame.height });
        const others = (ids: string[]): Box[] => [...basePage.nodes.filter(node => !ids.includes(node.id)).map(node => nodeBounds(absoluteNode(basePage, node))), ...basePage.frames.map(frameBox)];
        if (operation.mode === 'frame') {
            const frame = basePage.frames.find(item => item.id === operation.id);
            const snap = frame ? snapMove(frameBox(frame), basePage.frames.filter(item => item.id !== frame.id).map(frameBox), dx, dy, threshold) : { dx, dy, guides: [] };
            targetPage.frames = targetPage.frames.map(item => item.id === operation.id ? { ...item, ...boundFrame({ x: item.x + snap.dx, y: item.y + snap.dy }, item, WORKSPACE) } : item);
            setGuides(snap.guides);
        }
        else if (operation.mode === 'resize') {
            const node = basePage.nodes.find(item => item.id === operation.id);
            const snap = node && node.rotation === 0 && !event.shiftKey ? snapResize(nodeBounds(absoluteNode(basePage, node)), operation.corner, dx, dy, others([node.id]), threshold) : { dx, dy, guides: [] };
            targetPage.nodes = targetPage.nodes.map(item => item.id === operation.id ? resizeNode(item, operation.corner, snap.dx, snap.dy, event.shiftKey) : item);
            setGuides(snap.guides);
        }
        else {
            const moving = basePage.nodes.filter(node => operation.ids.includes(node.id)).map(node => nodeBounds(absoluteNode(basePage, node)));
            const snap = moving.length ? snapMove(unionBox(moving), others(operation.ids), dx, dy, threshold) : { dx, dy, guides: [] };
            targetPage.nodes = moveNodes(targetPage.nodes, operation.ids, snap.dx, snap.dy);
            setGuides(snap.guides);
        }
        previewRef.current = next;
        setPreview(next);
    };
    const end = () => {
        const sketch = freehand.current;
        if (sketch) {
            freehand.current = null; setFreehandView(null);
            const node = createFreehandNode(sketch.trail, sketch.kind, sketch.straight), target = doc.pages.find(item => item.id === sketch.pageId);
            if (node && target)
                apply({ ...doc, pages: doc.pages.map(item => item.id === sketch.pageId ? { ...item, nodes: [...item.nodes, placeNode(numberedNode(node, target.nodes), frameAt(target, sketch.trail[0]!))] } : item) });
            return;
        }
        const draft = pen.current;
        if (draft?.closing) {
            finishPen(true, true);
            return;
        }
        if (draft?.dragging) {
            syncPen({ ...draft, dragging: false });
            return;
        }
        const drawing = creation.current;
        if (drawing) {
            const next = previewRef.current ?? { ...drawing.base, pages: drawing.base.pages.map(item => item.id === drawing.pageId ? { ...item, nodes: [...item.nodes, placeNode(drawing.node, drawing.frame)] } : item) };
            const target = next.pages.find(item => item.id === drawing.pageId);
            if (target) target.nodes = target.nodes.map(node => node.id === drawing.node.id ? numberedNode(node, target.nodes.filter(item => item.id !== node.id)) : node);
            if (apply(next)) { setSelection([drawing.node.id]); setTool(DEFAULT_TOOL); }
            creation.current = null; previewRef.current = null; setPreview(null);
            return;
        }
        const operation = drag.current, next = previewRef.current;
        if (operation && next && operation.moved) {
            const target = next.pages.find(item => item.id === page.id);
            if (operation.mode === 'move' && target) {
                // 놓은 곳의 프레임으로 소속을 바꾼다(화면 위치 유지). 프레임 밖이면 페이지 직속.
                const destination = frameAt(target, operation.pointer);
                target.nodes = target.nodes.map(node => operation.ids.includes(node.id) ? reparentNode(target, node, destination) : node);
            }
            apply(next);
        }
        else if (operation?.mode === 'move')
            setSelection([operation.cycle ?? operation.id]);
        else if (operation?.mode === 'frame') { setFrameId(operation.id); setSelection([]); }
        drag.current = null; previewRef.current = null; setPreview(null); setGuides([]); };
    /** 프레임 이름표를 누르면 프레임 이동(놓으면 확정, 안 움직이면 선택). */
    const frameBegin = (event: ReactPointerEvent<HTMLDivElement>): boolean => {
        const caption = event.button === 0 && !spaceHand ? captionAt(event) : null;
        const id = caption?.getAttribute('data-frame-id');
        if (id) setCaptionFrame(id);
        if (!caption || !id || caption.getAttribute('data-page-editing') === 'true' || (event.target as Element).closest('input'))
            return false;
        event.preventDefault();
        setContextMenu(null); setSelection([]);
        drag.current = { startX: event.clientX, startY: event.clientY, id, ids: [], corner: 'se', mode: 'frame', base: doc, moved: false, pointer: pagePoint(event) };
        // 이름표에 캡처해야 더블 클릭(이름 변경)이 이름표에 전달된다. 이동·놓기는 뷰포트로 버블링된다.
        caption.setPointerCapture(event.pointerId);
        stage.current?.focus({ preventScroll: true });
        return true;
    };
    const cancelObject = () => { if (pen.current?.dragging || pen.current?.closing) syncPen({ ...pen.current, dragging: false, closing: false }); freehand.current = null; setFreehandView(null); creation.current = null; drag.current = null; previewRef.current = null; setPreview(null); setGuides([]); };
    /** 그리는 객체 조작이 진행 중인지. 포인터 이동·놓기는 뷰포트에서 한 번만 처리한다. */
    const objectBusy = () => Boolean(creation.current || freehand.current || drag.current || (pen.current && activeTool === 'pen'));
    /** 그리기 도구는 페이지 밖 작업공간에서 시작해도 객체를 만든다. */
    const drawsOutside = (event: ReactPointerEvent<HTMLDivElement>) => event.button === 0 && !spaceHand && activeTool !== 'hand' && activeTool !== 'select' && !(event.target as Element).closest('[data-ui-id="rd.canvas.caption"],[data-quick-tools],[role="menu"],input,textarea,select');
    const stagePoint = (event: ReactPointerEvent<HTMLDivElement>): Point => {
        const rect = stage.current!.getBoundingClientRect();
        return { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom };
    };
    const marqueeBegin = (event: ReactPointerEvent<HTMLDivElement>): boolean => {
        const target = event.target as Element;
        if (event.button !== 0 || spaceHand || activeTool !== 'select' || !stage.current || target.closest('[data-ui-id="rd.canvas.caption"],[data-quick-tools],[role="menu"],input,textarea,select,[data-node-id],[data-resize]'))
            return false;
        const point = stagePoint(event), additive = event.shiftKey || event.ctrlKey || event.metaKey;
        marquee.current = { start: point, end: point, base: additive ? selection : [], additive };
        setMarqueeView({ start: point, end: point });
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
        return true;
    };
    const marqueeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const box = marquee.current;
        if (!box)
            return false;
        box.end = stagePoint(event);
        setMarqueeView({ start: box.start, end: box.end });
        const hits = marqueeSelection(page.nodes.map(node => absoluteNode(page, node)), box.start, box.end);
        setSelection(box.additive ? [...box.base, ...hits.filter(id => !box.base.includes(id))] : hits);
        return true;
    };
    const marqueeEnd = () => { if (!marquee.current) return false; marquee.current = null; setMarqueeView(null); stage.current?.focus({ preventScroll: true }); return true; };
    const trackCaption = (event: ReactPointerEvent<HTMLDivElement>) => {
        const onCaption = event.target instanceof Element ? event.target.closest('[data-ui-id="rd.canvas.caption"]')?.getAttribute('data-frame-id') : null;
        const near = onCaption ?? (stage.current ? captionZoneFrame(visiblePage.frames, pagePoint(event), zoom) : null);
        if (near !== captionFrame)
            setCaptionFrame(near);
        if (marqueeMove(event))
            return;
        workspace.move(event);
    };
    const openContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
        const viewport = workspace.viewport.current;
        if (!viewport)
            return;
        const id = (event.target as Element).closest('[data-node-id]')?.getAttribute('data-node-id') ?? hitNodes(page, pagePoint(event), Math.max(HIT_TOLERANCE / zoom, 5)).at(-1)?.id;
        const ids = id ? (selection.includes(id) ? selectedNodes.map(node => node.id) : [id]) : selectedNodes.map(node => node.id);
        if (id && !selection.includes(id))
            setSelection([id]);
        const rect = viewport.getBoundingClientRect();
        setContextMenu({ x: Math.max(0, Math.min(rect.width - 144, event.clientX - rect.left)), y: Math.max(0, Math.min(rect.height - 42, event.clientY - rect.top)), ids });
    };
    const importFile = async (file: File | undefined) => { if (!file)
        return; try {
        if (file.size > 5000000)
            throw new Error('원본 파일은 5MB 이하여야 합니다.');
        const next = parseDocument(await file.text());
        next.title = filenameStem(file.name).slice(0, 200) || next.title;
        if (apply(next)) {
            setPageId(next.pages[0]!.id);
            setSelection([]);
            setHome(false);
            setNotice('원본을 열었습니다.');
        }
    }
    catch (error) {
        setNotice(error instanceof Error ? error.message : '파일 읽기 실패');
    } };
    const exportPng = async () => {
        setBusy(true);
        try {
            if (!activeFrame)
                throw new Error('프레임이 없습니다.');
            const blob = await createPng(doc, page.id, activeFrame.id);
            downloadFile(frameFilename(doc.pages.indexOf(page), page.frames.indexOf(activeFrame), activeFrame) + '.png', blob);
        }
        catch (error) {
            setNotice(error instanceof Error ? error.message : 'PNG 생성 실패');
        }
        finally {
            setBusy(false);
        }
    };
    const exportNamedFile = async (value: string, format: OutputFormat) => {
        if (!fileAction) return;
        const { title, filename } = prepareOutput(value, fileAction, format);
        const next = { ...doc, title };
        setBusy(true);
        try {
            // Recorded as an RD run (REQ-0023): RD has no server API of its own.
            await recordRun('rd', { kind: fileAction === 'spec' ? '명세 내보내기' : '파일 저장', title: filename, target: filename, detail: { format, page: page.name } }, async () => {
                const { body, mime } = await createDocumentOutput(next, page.id, fileAction, format);
                if (!apply(next)) throw new Error('문서 이름을 적용하지 못했습니다.');
                downloadFile(filename, body, mime);
            });
            setFileAction(null);
        }
        finally {
            setBusy(false);
        }
    };
    const reorder = (offset: number) => {
        if (!selected)
            return;
        const nodes = [...page.nodes];
        const index = nodes.findIndex(node => node.id === selected.id);
        // 같은 프레임(또는 같은 페이지 직속) 안의 이웃과 순서를 바꾼다.
        const siblings = nodes.map((node, at) => [node, at] as const).filter(([node]) => node.frameId === selected.frameId).map(([, at]) => at);
        const destination = siblings[siblings.indexOf(index) + offset];
        if (destination === undefined)
            return;
        nodes.splice(index, 1);
        nodes.splice(destination, 0, selected);
        updatePage({ nodes });
    };
    return <div {...ui('rd.shell')} className="rd-editor" data-left={leftClosed ? 'closed' : undefined} style={{ '--ct-right': rightWidth + 'px' } as CSSProperties} tabIndex={-1} onKeyDown={keydown} onCopy={event => { if (editing && mode === 'design') copyObjects(event, 'copy'); }} onCut={event => { if (editing && mode === 'design') copyObjects(event, 'cut'); }} onPaste={event => { if (editing && mode === 'design') pasteObjects(event); }} onPointerDownCapture={event => { if (!(event.target as Element).closest('[role="menu"]'))
        setContextMenu(null); }}>
    <Header leftClosed={leftClosed} onLeftToggle={() => setLeftClosed(!leftClosed)} section={home ? null : section} onSection={next => { setSection(next); setHome(false); setContextMenu(null); setCaptionFrame(null); }} onExport={() => setFileAction('spec')} onHome={() => { setHome(true); setHomeClicks(n => n + 1); setContextMenu(null); setCaptionFrame(null); }}><input {...ui('rd.document.file-input')} ref={input} hidden type="file" accept=".json" onChange={event => { void importFile(event.target.files?.[0]); event.target.value = ''; }}/></Header>
    {/* The home picture sits between the QA (Code) sidebars (REQ-0095) and opens Help (REQ-0098). The same QaCode
        stays when QA is entered; outside the home screen an opened Help never takes its place. */}
    {(home || section === 'qa') && <FeatureHome feature="rd" reset={home ? homeClicks : -1} onDefault={() => { setSection('qa'); setHome(false); }} help={next => <Help onStart={startFromHome} onNext={next}/>}>{open =>
        <QaCode home={home ? <div {...ui('rd.home')} className="rd-home"><img src={rdLogo} alt="RD 홈 그림: 호수 위의 섬과 백조" title="눌러서 Help 보기" onClick={open} {...ui('rd.home.logo')}/></div> : undefined} onEnter={() => { setSection('qa'); setHome(false); }} onReproduce={reproduce} design={activeFrame && { name: activeFrame.name, capture: async screen => ({
        record: { ...intentRecord(doc, page.id, activeFrame, screen), capturedAt: new Date().toISOString() },
        image: btoa(Array.from(new Uint8Array(await (await createPng(doc, page.id, activeFrame.id)).arrayBuffer()), byte => String.fromCharCode(byte)).join('')),
    }) }}/>}</FeatureHome>}
    <div {...ui('rd.body')} className="rd-body" hidden={!editing}><Sidebar pages={doc.pages} page={page} selection={selection} frameId={activeFrame?.id} onAddPage={() => { const next = createPage(); next.frames[0]!.name = '프레임 1'; if (apply({ ...doc, pages: [...doc.pages, next] })) { setPageId(next.id); setSelection([]); } }} onSelectPage={id => { setPageId(id); setSelection([]); setHome(false); }} onSelectFrame={id => { setFrameId(id); setSelection([]); setHome(false); }} onSelectNode={selectNode} onRename={(target, name) => { if (target.kind === 'page') apply({ ...doc, pages: doc.pages.map(item => item.id === target.id ? { ...item, name } : item) }); else if (target.kind === 'frame') updateFrame(target.id, { name }); else updatePage({ nodes: page.nodes.map(item => item.id === target.id ? { ...item, name } : item) }); }} onDelete={target => { if (target.kind === 'page') removePage(target.id); else if (target.kind === 'frame') { const frame = page.frames.find(item => item.id === target.id); if (frame) removeFrame(frame); } else removeIds([target.id]); }}/>
    <main {...ui('rd.workspace')} className="rd-workspace"><div {...ui('rd.toolbar')} className="rd-toolbar"><div className="rd-toolbar-start"><button {...ui('rd.document.open')} title="원본 열기" aria-label="열기" onClick={() => input.current?.click()}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7V4h6l3 3h7v3M3 10h19l-4 10H3z"/></svg></button><button {...ui('rd.document.save')} title="선택한 페이지 저장" aria-label="페이지 저장" onClick={() => setFileAction('source')}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 3h14l4 4v14H3zM7 3v6h10V3M7 21v-8h10v8M14 5v2"/></svg></button><span {...ui('rd.toolbar.divider')} className="rd-toolbar-divider" role="separator" aria-orientation="vertical"/><div {...ui('rd.toolbar.mode')} className="rd-mode-switch" role="group" aria-label="캔버스 모드"><button {...ui('rd.toolbar.mode.design')} title="이젤: 디자인 편집" aria-label="이젤 (디자인 편집)" aria-pressed={mode === 'design'} onClick={() => { setMode('design'); setHome(false); }}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 3h14v11H5zM12 1.5V3M8.5 14 5.5 22.5M15.5 14l3 8.5M12 14v5"/></svg></button><button {...ui('rd.toolbar.mode.code')} title="코드: 프레임을 SVG·XML로 보기" aria-label="코드 보기" aria-pressed={mode === 'code'} onClick={() => { setMode('code'); setHome(false); setContextMenu(null); setCaptionFrame(null); }}><svg aria-hidden="true" viewBox="0 0 24 24"><path className="rd-icon-c" d="M17.5 7.2A7 7 0 1 0 17.5 16.8"/></svg></button></div></div>{mode === 'design' && !home && <div><select {...ui('rd.toolbar.zoom')} aria-label="확대 비율" value={zoom} onChange={event => workspace.setZoom(Number(event.target.value))}>{ZOOM_OPTIONS.map(value => <option key={value} value={value}>{Math.round(value * 100)}%</option>)}</select></div>}</div>
    {!home && mode === 'code' && <CodeView doc={doc} page={page} frameId={activeFrame?.id} onSelectFrame={id => { setFrameId(id); setSelection([]); }}/>}
    <div ref={workspace.viewport} hidden={home || mode !== 'design'} {...ui('rd.canvas.viewport')} data-tool={spaceHand ? 'pan' : activeTool.startsWith('addon:') ? 'addon' : activeTool} className={'rd-canvas-scroll ' + (workspace.gesture === 'pan' ? 'is-panning' : '')} style={{ backgroundPosition: workspace.view.x + 'px ' + workspace.view.y + 'px', backgroundSize: 16 * zoom + 'px ' + 16 * zoom + 'px' }} onMouseDown={event => { if (event.button === 1) event.preventDefault(); }} onAuxClick={event => { if (event.button === 1) event.preventDefault(); }} onPointerDown={event => {
            // 휠 클릭(가운데 버튼) 드래그는 어떤 도구·대상 위에서든 화면만 이동한다(브라우저 자동 스크롤 대신).
            if (event.button === 1) {
                setContextMenu(null);
                workspace.begin(event, true);
                return;
            }
            if (frameBegin(event))
                return;
            if (drawsOutside(event))
                begin(event);
            else if (!marqueeBegin(event))
                workspace.begin(event, spaceHand);
        }} onPointerMove={event => { if (workspace.panning()) workspace.move(event); else if (objectBusy()) move(event); else trackCaption(event); }} onPointerLeave={() => setCaptionFrame(null)} onContextMenu={openContextMenu} onWheelCapture={() => setContextMenu(null)} onPointerUp={() => { if (workspace.panning()) workspace.end(); else if (objectBusy()) end(); else if (!marqueeEnd()) workspace.end(); }} onPointerCancel={() => { if (workspace.panning()) workspace.cancel(); else if (objectBusy()) cancelObject(); else if (!marqueeEnd()) workspace.cancel(); }} onLostPointerCapture={() => { if (workspace.panning()) workspace.end(); else if (objectBusy()) cancelObject(); else if (!marqueeEnd()) workspace.end(); }}>
      <div {...ui('rd.canvas.world')} className="rd-canvas-world" style={{ width: workspace.world.width, height: workspace.world.height, transform: 'translate(' + workspace.view.x + 'px,' + workspace.view.y + 'px) scale(' + zoom + ')' }}>
          <div ref={stage} {...ui('rd.canvas.stage', page.id)} className="rd-stage" tabIndex={0} style={{ width: WORKSPACE.width, height: WORKSPACE.height }} onPointerDown={begin}>
            {visiblePage.frames.map(frame => <div key={frame.id} {...ui('rd.canvas.frame', frame.id)} className={'rd-frame ' + (activeFrame?.id === frame.id ? 'is-active ' : '') + (drag.current?.mode === 'frame' && drag.current.id === frame.id && preview ? 'is-moving' : '')} data-frame-x={frame.x} data-frame-y={frame.y} style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}/>)}
            <div {...ui('rd.canvas.artwork')} className="rd-art" dangerouslySetInnerHTML={{ __html: renderPageSvg(visible, page.id, true) }}/>
            {visibleSelectedNodes.map(item => absoluteNode(visiblePage, item)).map(node => <div key={node.id} {...ui('rd.canvas.selection', node.id)} className="rd-selection" style={{ left: node.x, top: node.y, width: node.width, height: node.height, transform: 'rotate(' + node.rotation + 'deg)' }}><span {...ui('rd.canvas.selection-size', node.id)} className="rd-size">{node.width} × {node.height}</span>{(['nw', 'ne', 'sw', 'se'] as const).map(corner => <button key={corner} {...ui('rd.canvas.resize', node.id + ':' + corner)} aria-label={corner === 'se' ? '크기 조절' : ({ nw: '좌상단', ne: '우상단', sw: '좌하단' }[corner] + ' 크기 조절')} data-resize={node.id} data-corner={corner} className={'rd-resize rd-resize-' + corner}/>)}</div>)}
            {marqueeView && <div {...ui('rd.canvas.marquee')} className="rd-marquee" style={{ left: Math.min(marqueeView.start.x, marqueeView.end.x), top: Math.min(marqueeView.start.y, marqueeView.end.y), width: Math.abs(marqueeView.end.x - marqueeView.start.x), height: Math.abs(marqueeView.end.y - marqueeView.start.y), borderWidth: 1 / zoom }}/>}
            {freehandView && <svg {...ui('rd.canvas.freehand-preview')} className="rd-freehand-preview" width={WORKSPACE.width} height={WORKSPACE.height} viewBox={'0 0 ' + WORKSPACE.width + ' ' + WORKSPACE.height} aria-hidden="true"><polyline points={freehandView.trail.map(point => point.x + ',' + point.y).join(' ')} strokeWidth={freehandView.kind === 'brush' ? 12 : 2}/></svg>}
            {guides.length > 0 && <SmartGuides guides={guides} zoom={zoom}/>}
            {penView?.pageId === page.id && <PenPreview draft={penView} zoom={zoom} width={WORKSPACE.width} height={WORKSPACE.height}/>}
            {visiblePage.frames.map(frame => <div key={frame.id} className="rd-frame-label" style={{ left: frame.x, top: frame.y, transform: 'scale(' + 1 / zoom + ')' }}><FrameCaption frame={frame} active={activeFrame?.id === frame.id} moving={drag.current?.mode === 'frame' && drag.current.id === frame.id && Boolean(preview)} shown={captionFrame === frame.id} maxWidth={frame.width * zoom} onRename={name => updateFrame(frame.id, { name })} onFinish={() => stage.current?.focus()}/></div>)}
          </div>
      </div>
          <div {...ui('rd.canvas.bounds')} className="rd-world-bounds" aria-hidden="true" style={{ left: workspace.view.x, top: workspace.view.y, width: workspace.world.width * zoom, height: workspace.world.height * zoom }}/>
          <QuickTools canUndo={history.past.length > 0} canRedo={history.future.length > 0} onUndo={undoEdit} onRedo={redoEdit} tool={activeTool} notice={notice} addons={shapeAddons} onTool={next => { setTool(next); setContextMenu(null); stage.current?.focus({ preventScroll: true }); }}/>
      {contextMenu && <div {...ui('rd.canvas.context-menu')} ref={menuRef} className="rd-context-menu" role="menu" aria-label="캔버스 메뉴" tabIndex={-1} style={{ left: contextMenu.x, top: contextMenu.y }} onPointerDown={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setContextMenu(null);
        stage.current?.focus({ preventScroll: true });
    } }}><button {...ui('rd.canvas.context-delete')} role="menuitem" disabled={!contextMenu.ids.length} onClick={() => removeIds(contextMenu.ids)}>삭제</button></div>}
    </div></main>
    <aside {...ui('rd.properties', selected?.id ?? page.id)} className="rd-inspector"><div {...ui('rd.properties.heading')} className="rd-section-title">{selectedNodes.length > 1 ? 'SELECTION' : selected ? 'ELEMENT' : 'PAGE'} <span>{selectedNodes.length > 1 ? selectedNodes.length + '개' : selected?.kind ?? 'canvas'}</span></div>
    {selectedNodes.length > 1 ? <div {...ui('rd.properties.multiple')} className="rd-multiple-selection"><strong>{selectedNodes.length}개 객체 선택</strong><p>Ctrl/Cmd + 클릭으로 추가하거나 해제합니다.</p><div className="rd-grid"><button {...ui('rd.layers.duplicate')} onClick={duplicate}>복제</button><button {...ui('rd.layers.delete')} onClick={remove}>삭제</button></div><p>Ctrl/Cmd + C · X · V</p></div> : selected ? <><Field uiId="rd.properties.name" label="요소 이름" value={selected.name} onChange={name => updateNode({ name })}/><div className="rd-grid">{(['x', 'y', 'width', 'height', 'rotation', 'radius', 'strokeWidth', 'opacity'] as const).map(key => <Field uiId={FIELD_IDS[key]} key={key} label={key} type="number" value={selected[key]} step={key === 'opacity' ? 0.05 : 1} onChange={value => updateNode({ [key]: Number(value) })}/>)}</div><div className="rd-grid"><Field uiId="rd.properties.fill" label="채우기" type="color" value={selected.fill} onChange={fill => updateNode({ fill })}/><Field uiId="rd.properties.stroke" label="테두리" type="color" value={selected.stroke} onChange={stroke => updateNode({ stroke })}/></div>
    {selected.kind === 'text' && <><h3 {...ui('rd.typography.heading')}>Typography</h3><label className="rd-field"><span>텍스트</span><textarea {...ui('rd.properties.text')} aria-label="텍스트" value={selected.text} onChange={event => updateNode({ text: event.target.value })}/></label><Field uiId="rd.properties.fontFamily" label="글꼴" value={selected.fontFamily} onChange={fontFamily => updateNode({ fontFamily })}/><div className="rd-grid">{(['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing'] as const).map(key => <Field uiId={FIELD_IDS[key]} key={key} label={key} type="number" value={selected[key]} step={key === 'lineHeight' ? 0.1 : 1} onChange={value => updateNode({ [key]: Number(value) })}/>)}</div></>}
    {selected.kind === 'path' && selected.path && <><h3 {...ui('rd.path.heading')}>Path</h3><label {...ui('rd.properties.pathClosed')} className="rd-toggle"><input type="checkbox" checked={selected.path.closed} onChange={event => updateNode({ path: { ...selected.path!, closed: event.target.checked } })}/>닫힌 경로 (열린 경로는 채우지 않음)</label><p className="rd-help">점 {selected.path.points.length}개</p></>}
    <h3 {...ui('rd.effects.heading')}>Effects</h3><label {...ui('rd.effects.shadow.enabled')} className="rd-toggle"><input type="checkbox" checked={selected.shadow.enabled} onChange={event => updateNode({ shadow: { ...selected.shadow, enabled: event.target.checked } })}/>그림자</label>{selected.shadow.enabled && <div className="rd-grid">{(['x', 'y', 'blur', 'opacity'] as const).map(key => <Field uiId={SHADOW_IDS[key]} key={key} label={'shadow.' + key} type="number" value={selected.shadow[key]} step={key === 'opacity' ? 0.05 : 1} onChange={value => updateNode({ shadow: { ...selected.shadow, [key]: Number(value) } })}/>)}<Field uiId="rd.effects.shadow.color" label="그림자 색상" type="color" value={selected.shadow.color} onChange={color => updateNode({ shadow: { ...selected.shadow, color } })}/></div>}
    <label className="rd-field"><span>설계 의도</span><textarea {...ui('rd.properties.notes')} aria-label="설계 의도" value={selected.notes} onChange={event => updateNode({ notes: event.target.value })}/></label><div className="rd-grid"><button {...ui('rd.layers.duplicate')} onClick={duplicate}>복제</button><button {...ui('rd.layers.delete')} onClick={remove}>삭제</button><button {...ui('rd.layers.forward')} onClick={() => reorder(1)}>앞으로</button><button {...ui('rd.layers.backward')} onClick={() => reorder(-1)}>뒤로</button></div></>
            : <><Field uiId="rd.page.name" label="페이지 이름" value={page.name} onChange={name => updatePage({ name })}/><label className="rd-field"><span>페이지 설명</span><textarea {...ui('rd.page.notes')} aria-label="페이지 설명" value={page.notes} onChange={event => updatePage({ notes: event.target.value })}/></label>
    {activeFrame && <><h3 {...ui('rd.frame.heading')}>Frame</h3><Field uiId="rd.frame.name" uiInstance={activeFrame.id} label="프레임 이름" value={activeFrame.name} onChange={name => updateFrame(activeFrame.id, { name })}/><div className="rd-grid"><Field uiId="rd.frame.x" label="프레임 x" type="number" value={activeFrame.x} onChange={x => updateFrame(activeFrame.id, { x: Number(x) })}/><Field uiId="rd.frame.y" label="프레임 y" type="number" value={activeFrame.y} onChange={y => updateFrame(activeFrame.id, { y: Number(y) })}/><Field uiId="rd.frame.width" label="프레임 너비" type="number" value={activeFrame.width} onChange={width => updateFrame(activeFrame.id, { width: Number(width) })}/><Field uiId="rd.frame.height" label="프레임 높이" type="number" value={activeFrame.height} onChange={height => updateFrame(activeFrame.id, { height: Number(height) })}/></div><Field uiId="rd.frame.background" label="프레임 배경" type="color" value={activeFrame.background} onChange={background => updateFrame(activeFrame.id, { background })}/><label {...ui('rd.frame.clip')} className="rd-toggle"><input type="checkbox" checked={activeFrame.clip} onChange={event => updateFrame(activeFrame.id, { clip: event.target.checked })}/>내용 자르기 (프레임 밖은 숨김)</label><label className="rd-field"><span>프레임 설명</span><textarea {...ui('rd.frame.notes')} aria-label="프레임 설명" value={activeFrame.notes} onChange={event => updateFrame(activeFrame.id, { notes: event.target.value })}/></label><button {...ui('rd.frame.delete')} disabled={page.frames.length <= 1} onClick={() => removeFrame(activeFrame)}>프레임 삭제</button></>}<h3 {...ui('rd.guidelines.heading')}>Design specification</h3><label className="rd-field"><span>공통 디자인 규칙</span><textarea {...ui('rd.guidelines.description')} aria-label="공통 디자인 규칙" value={doc.guidelines} onChange={event => apply({ ...doc, guidelines: event.target.value })}/></label>{doc.tokens.colors.map((token, index) => <Field uiId="rd.guidelines.color" uiInstance={String(index)} key={index} label={token.name} type="color" value={token.value} onChange={value => apply({ ...doc, tokens: { ...doc.tokens, colors: doc.tokens.colors.map((item, at) => at === index ? { ...item, value } : item) } })}/>)}<Field uiId="rd.guidelines.spacing" label="간격 규격 (px)" value={doc.tokens.spacing.join(', ')} onChange={value => apply({ ...doc, tokens: { ...doc.tokens, spacing: value.split(',').map(Number) } })}/><Field uiId="rd.guidelines.radii" label="모서리 규격 (px)" value={doc.tokens.radii.join(', ')} onChange={value => apply({ ...doc, tokens: { ...doc.tokens, radii: value.split(',').map(Number) } })}/></>}
    <h3 {...ui('rd.exports.heading')}>Frame exports{activeFrame ? ' · ' + activeFrame.name : ''}</h3><button {...ui('rd.exports.zip')} disabled={busy} onClick={() => setFileAction('bundle')}>전체 출력 ZIP ↓</button><div className="rd-grid"><button {...ui('rd.exports.svg')} disabled={!activeFrame} onClick={() => { if (activeFrame) downloadFile(frameFilename(doc.pages.indexOf(page), page.frames.indexOf(activeFrame), activeFrame) + '.svg', renderFrameSvg(doc, page.id, activeFrame.id), 'image/svg+xml'); }}>SVG ↓</button><button {...ui('rd.exports.png')} disabled={busy} onClick={() => { void exportPng(); }}>{busy ? '생성 중…' : 'PNG ↓'}</button></div><p {...ui('rd.exports.help')} className="rd-help">선택한 프레임만 그 경계로 잘라 출력합니다. 페이지 직속 객체는 출력하지 않습니다. 명세에는 모든 페이지·프레임의 수치가 포함됩니다.</p></aside></div>
    {fileAction && <FileDialog key={fileAction} kind={fileAction} title={doc.title} pageName={page.name} pageCount={doc.pages.length} busy={busy} onConfirm={exportNamedFile} onCancel={() => setFileAction(null)}/>} 
  </div>;
}
/** 끌기 중 정렬선(가로·세로 직선)과 같은 간격 표시(양끝 눈금·수치). 선 굵기·글자는 화면 크기로 고정. */
function SmartGuides({ guides, zoom }: { guides: Guide[]; zoom: number }) {
    const tick = 4 / zoom, font = 11 / zoom;
    return <svg {...ui('rd.canvas.guides')} className="rd-guides" width={WORKSPACE.width} height={WORKSPACE.height} aria-hidden="true">
        {guides.map((guide, index) => {
            const point = (along: number, across: number) => guide.axis === 'x' ? { x: along, y: across } : { x: across, y: along };
            if (guide.type === 'align') {
                const a = point(guide.at, guide.from), b = point(guide.at, guide.to);
                return <line key={index} data-guide="align" x1={a.x} y1={a.y} x2={b.x} y2={b.y}/>;
            }
            const a = point(guide.from, guide.at), b = point(guide.to, guide.at), middle = point((guide.from + guide.to) / 2, guide.at), label = String(guide.size), width = (label.length * 6.5 + 8) / zoom, height = 15 / zoom;
            const end = (along: number) => { const p = point(along, guide.at - tick), q = point(along, guide.at + tick); return <line x1={p.x} y1={p.y} x2={q.x} y2={q.y}/>; };
            return <g key={index} data-guide="gap" data-size={guide.size}><line x1={a.x} y1={a.y} x2={b.x} y2={b.y}/>{end(guide.from)}{end(guide.to)}<g className="rd-gap-label"><rect x={middle.x - width / 2} y={middle.y - height / 2} width={width} height={height} rx={2 / zoom}/><text x={middle.x} y={middle.y} fontSize={font} textAnchor="middle" dominantBaseline="central">{label}</text></g></g>;
        })}
    </svg>;
}
function PenPreview({ draft, zoom, width, height }: { draft: PenDraft; zoom: number; width: number; height: number }) {
    const last = draft.points.at(-1), first = draft.points[0], size = 7 / zoom;
    const nearFirst = Boolean(first && draft.points.length >= 2 && draft.cursor && Math.hypot(draft.cursor.x - first.x, draft.cursor.y - first.y) * zoom <= PEN_CLOSE_DISTANCE);
    const rubber = last && draft.cursor && !draft.dragging ? 'M ' + last.x + ' ' + last.y + ' C ' + last.outX + ' ' + last.outY + ' ' + (nearFirst && first ? first.inX + ' ' + first.inY + ' ' + first.x + ' ' + first.y : draft.cursor.x + ' ' + draft.cursor.y + ' ' + draft.cursor.x + ' ' + draft.cursor.y) : '';
    return <svg {...ui('rd.canvas.pen-preview')} className="rd-pen-preview" width={width} height={height} viewBox={'0 0 ' + width + ' ' + height} data-points={draft.points.length} aria-hidden="true">
        {draft.points.length >= 2 && <path className="rd-pen-path" d={pathToSvg({ closed: false, points: draft.points })}/>}
        {rubber && <path className="rd-pen-rubber" d={rubber}/>}
        {draft.points.map((item, index) => <g key={index}>
            {(item.inX !== item.x || item.inY !== item.y || item.outX !== item.x || item.outY !== item.y) && <><path className="rd-pen-handle" d={'M ' + item.inX + ' ' + item.inY + ' L ' + item.x + ' ' + item.y + ' L ' + item.outX + ' ' + item.outY}/><circle cx={item.inX} cy={item.inY} r={size / 2}/><circle cx={item.outX} cy={item.outY} r={size / 2}/></>}
            <rect className={index === 0 && nearFirst ? 'is-closing' : ''} x={item.x - size / 2} y={item.y - size / 2} width={size} height={size}/>
        </g>)}
    </svg>;
}
