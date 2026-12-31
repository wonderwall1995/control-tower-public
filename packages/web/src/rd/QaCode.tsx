import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { parseScreenRecord } from '@wonderwall1995/control-tower-rd';
import type { CompareResult, ScreenRecord } from '@wonderwall1995/control-tower-rd';
import type { CaptureList, CaptureMeta, CollectResult } from '@control-tower/shared/rd.ts';
import { toast } from '../toast';
import { changeBoxes, changeTone, describeChange, groupByRegion } from './qaBundle.ts';
import { byScreen, compareCaptures, DEFAULT_CHOICE, pairing, type Capture, type CompareMode, type GoldenChoice } from './qaCompare.ts';
import { QaView } from './QaView.tsx';
import { ui } from './ui.ts';

const KIND: Record<CaptureMeta['kind'], string> = { web: '웹', app: '앱', design: 'Design' };
const VIEWS = [['side', '나란히'], ['overlay', '겹쳐 보기'], ['selected', '대상만']] as const;
const MODES = [['branch', '브랜치 비교'], ['spec', '명세 비교']] as const;
const SIDES = { branch: [['old', '이전'], ['new', '최신']], spec: [['spec', '명세'], ['built', '브랜치']] } as const;
const LISTS = [['gallery', '갤러리'], ['rows', '기록']] as const;
/** 갤러리에서 화면마다 처음 보이는 수(2열 × 3줄) */
const PAGE = 6;
/** 개인 설정(이 브라우저): 어느 쪽을 Golden으로 볼지와 목록 모양 */
function saved<T>(key: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem('control-tower:rd:qa:' + key) ?? 'null') ?? fallback; }
    catch { return fallback; }
}
function save(key: string, value: unknown) {
    try { localStorage.setItem('control-tower:rd:qa:' + key, JSON.stringify(value)); }
    catch { /* 저장할 수 없으면 이번 방문에만 적용한다. */ }
}
const EMPTY: CaptureList = { projects: [], captures: [], golden: {} };
const address = (capture: CaptureMeta, part = '') => `/api/rd/captures/${encodeURIComponent(capture.project)}/${capture.id}${part}`;
const time = (iso: string) => new Date(iso).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const caption = (meta: CaptureMeta) => (meta.kind === 'design' ? '명세' : meta.branch ?? KIND[meta.kind]) + ' · ' + time(meta.capturedAt);

async function send<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    if (!response.ok)
        throw new Error(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `요청 실패(${response.status})`);
    return (response.status === 204 ? undefined : await response.json()) as T;
}

async function load(meta: CaptureMeta): Promise<Capture> {
    const record = parseScreenRecord(await send(address(meta, '/record')));
    if (!meta.image)
        return { meta, record, pixels: null };
    const image = new Image();
    image.src = address(meta, '/image');
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    return { meta, record, pixels: { width, height, data: new Uint8Array(data.buffer) } };
}

interface ShotProps {
    capture: Capture;
    result: CompareResult | null;
    side: 'before' | 'after';
    selected: string | null;
    minor: boolean;
    /** 겹쳐 보기에서 위에 얹을 Golden */
    over?: Capture | undefined;
    opacity?: number;
    onPick: (id: string) => void;
}
/** 스크린샷과 변경 상자. 상자는 화면 크기에 대한 비율로 놓아 칸 너비에 맞춰 함께 줄어든다. */
function Shot({ capture, result, side, selected, minor, over, opacity, onPick }: ShotProps) {
    const { record, pixels, meta } = capture;
    const dpr = record.environment.devicePixelRatio;
    const width = pixels ? pixels.width / dpr : record.document.width;
    const height = pixels ? pixels.height / dpr : record.document.height;
    const percent = (value: number, total: number) => value / total * 100 + '%';
    const boxes = result ? changeBoxes(result, minor, side).filter(box => over || box.side === side) : [];
    return <div className="rd-qc-shot" style={{ aspectRatio: width + ' / ' + height, maxWidth: width }}>
        {meta.image ? <img src={address(meta, '/image')} alt={meta.screen + ' ' + time(meta.capturedAt)}/> : <p className="rd-help">스크린샷이 없는 캡처입니다.</p>}
        {over?.meta.image && <img src={address(over.meta, '/image')} alt="Golden" style={{ opacity }}/>}
        {boxes.map(box => <button key={box.change.id} type="button" {...ui('rd.code-qa.box', side + '.' + box.change.id)}
            className={'rd-qa-box is-' + changeTone(box.change) + (selected === box.change.id ? ' is-selected' : '')}
            aria-label={box.change.label + ' ' + describeChange(box.change)} title={describeChange(box.change)}
            style={{ left: percent(box.x, width), top: percent(box.y, height), width: percent(box.w, width), height: percent(box.h, height) }}
            onClick={() => onPick(box.change.id)}/>)}
    </div>;
}

export interface QaCodeProps {
    /** Design에서 보고 있는 프레임을 화면 `screen`의 캡처로 만든다. 프레임이 없으면 없다. */
    design?: { name: string; capture: (screen: string) => Promise<{ record: ScreenRecord; image: string }> } | undefined;
    onReproduce: (golden: ScreenRecord, selected: ScreenRecord, result: CompareResult) => void;
    /** 로고 화면: 가운데 비교 영역 대신 이 그림을 두고, 양쪽 사이드바에서 누르면 `onEnter`로 QA에 들어간다. */
    home?: ReactNode;
    onEnter?: () => void;
}

/** QA (Code): 캡처 이력에서 화면을 고르면 명세나 다른 브랜치를 Golden으로, 다른 시점의 캡처와 요소 속성값으로 대조한다(REQ-0085). 칸·탭·목록 모양은 Safe-room을 따른다. */
export function QaCode({ design, onReproduce, home, onEnter }: QaCodeProps) {
    const [list, setList] = useState<CaptureList>(EMPTY);
    const [project, setProject] = useState('');
    const [picked, setPicked] = useState<string | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const [report, setReport] = useState(false);
    const [view, setView] = useState<(typeof VIEWS)[number][0]>('side');
    const [opacity, setOpacity] = useState(0.5);
    const [minor, setMinor] = useState(false);
    const [change, setChange] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [notes, setNotes] = useState<string[]>([]);
    const [pair, setPair] = useState<{ selected: Capture; golden: Capture | null } | null>(null);
    const [error, setError] = useState('');
    const changeList = useRef<HTMLDivElement>(null);
    /** null이면 명세가 있는 화면은 명세 비교, 없으면 브랜치 비교 */
    const [mode, setMode] = useState<CompareMode | null>(null);
    const [otherId, setOtherId] = useState<string | null>(null);
    const [choice, setChoice] = useState<GoldenChoice>(() => ({ ...DEFAULT_CHOICE, ...saved<Partial<GoldenChoice>>('golden', {}) }));
    const [listView, setListView] = useState<(typeof LISTS)[number][0]>(() => saved('list', 'gallery'));
    const [full, setFull] = useState<string[]>([]);

    /** 서버 작업 하나: 끝나면 목록을 다시 읽고, 실패는 알린다. */
    const run = async (work: () => Promise<void>) => {
        setBusy(true);
        try {
            await work();
            const next = await send<CaptureList>('/api/rd/captures');
            setList(next);
            setProject(current => current || next.captures[0]?.project || next.projects[0] || '');
        }
        catch (reason) {
            toast.error((reason as Error).message);
        }
        finally {
            setBusy(false);
        }
    };
    useEffect(() => { void run(async () => {}); }, []);

    const captures = list.captures.filter(item => item.project === project);
    const selected = captures.find(item => item.id === picked);
    const screen = selected ? captures.filter(item => item.screen === selected.screen) : [];
    const marked = selected && list.golden[project + '/' + selected.screen];
    const paired = selected && pairing(screen, selected, { mode, other: otherId, choice, marked });
    const goldenMeta = paired?.golden ?? null, targetMeta = paired?.target;
    /** 화면마다 명세 중 Golden 후보: 지정된 것, 없으면 가장 최근 명세 */
    const specOf = (name: string) => {
        const specs = captures.filter(item => item.screen === name && item.kind === 'design');
        return (specs.find(item => item.id === list.golden[project + '/' + name]) ?? specs[0])?.id;
    };
    useEffect(() => {
        setPair(null);
        setChange(null);
        setError('');
        if (!targetMeta)
            return;
        let current = true;
        Promise.all([load(targetMeta), goldenMeta ? load(goldenMeta) : null]).then(
            ([one, two]) => { if (current) setPair({ selected: one, golden: two }); },
            (reason: Error) => { if (current) setError('캡처를 읽지 못했습니다: ' + reason.message); });
        return () => { current = false; };
    }, [targetMeta?.id, goldenMeta?.id, project]);
    const result = useMemo(() => pair?.golden ? compareCaptures(pair.golden, pair.selected) : null, [pair]);
    const shown = result?.changes.filter(item => minor || item.severity === 'change') ?? [];
    useEffect(() => { changeList.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }); }, [change]);

    const collect = () => run(async () => {
        const outcome = await send<CollectResult>(`/api/rd/captures/${encodeURIComponent(project)}/collect`, 'POST');
        setNotes([...outcome.warnings, ...outcome.problems]);
        toast.success(`새 캡처 ${outcome.added}개, 이미 있는 캡처 ${outcome.known}개`);
    });
    const addDesign = () => run(async () => {
        const { added } = await send<{ added: boolean }>(`/api/rd/captures/${encodeURIComponent(project)}/design`, 'POST', await design!.capture(selected!.screen));
        toast.success(added ? `「${design!.name}」을 ${selected!.screen} 이력에 넣었습니다.` : '이미 있는 캡처입니다.');
    });
    const pick = (id: string) => { setPicked(id); setOtherId(null); setReport(false); };
    const chooseSide = (side: string) => {
        const next = { ...choice, [paired!.mode]: side } as GoldenChoice;
        setChoice(next);
        save('golden', next);
    };
    const remove = () => {
        if (window.confirm('이 캡처 보관본을 지울까요?'))
            void run(async () => { await send(address(selected!), 'DELETE'); setPicked(null); });
    };
    const count = (name: string) => list.captures.filter(item => item.project === name).length;

    return <div {...ui('rd.code-qa')} className="rd-qc" onClickCapture={event => { if (home && (event.target as Element).closest('aside button')) onEnter?.(); }}>
        <aside {...ui('rd.code-qa.history')} className="rd-qc-left" aria-label="캡처 이력">
            <div className="rd-qc-source">
                <select {...ui('rd.code-qa.project')} aria-label="프로젝트" value={project} onChange={event => { setProject(event.target.value); setPicked(null); setMode(null); setNotes([]); }}>
                    {list.projects.map(name => <option key={name} value={name}>{name}{count(name) ? ` (${count(name)})` : ''}</option>)}
                </select>
                <button type="button" {...ui('rd.code-qa.collect')} disabled={busy || !project} title="제품 저장소의 qa-captures/를 이 PC의 .local/rd로 복사합니다. 제품 저장소는 읽기만 합니다." onClick={() => void collect()}>수집</button>
            </div>
            <div className="rd-qc-views" role="group" aria-label="목록 모양">{LISTS.map(([id, label]) => <button key={id} type="button" {...ui('rd.code-qa.list-view', id)} aria-pressed={listView === id} onClick={() => { setListView(id); save('list', id); }}>{label}</button>)}</div>
            <div className="rd-qc-tree">
                {notes.map(note => <p key={note} className="rd-qc-note">{note}</p>)}
                {!captures.length && <p className="rd-help">캡처가 없습니다. 제품 테스트에서 rustyCapture를 실행한 뒤 수집을 누르세요.</p>}
                {byScreen(captures).map(([name, items]) => {
                    const key = project + '/' + name, spec = specOf(name), all = full.includes(key);
                    const visible = listView === 'rows' || all ? items : items.slice(0, PAGE);
                    const label = (item: CaptureMeta) => item.kind === 'design' ? '명세' : item.branch ?? KIND[item.kind];
                    const common = (item: CaptureMeta) => ({ key: item.id, type: 'button' as const, ...ui('rd.code-qa.capture', item.id), 'aria-current': picked === item.id ? 'true' as const : undefined,
                        title: `${time(item.capturedAt)} · ${KIND[item.kind]} · ${item.branch ?? '브랜치 없음'}${item.commit ? ' · 수집 시점 커밋 ' + item.commit.slice(0, 8) : ''}`, onClick: () => pick(item.id) });
                    const star = (item: CaptureMeta) => item.id === spec && <span className="rd-qc-star" role="img" aria-label="명세(Golden 후보)">★</span>;
                    return <div key={name}>
                        <button type="button" {...ui('rd.code-qa.screen', name)} className="rd-qc-row" aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>
                            <span className="rd-qc-arrow" aria-hidden="true">›</span><span className="rd-qc-name">{name}</span><small>{items.length}</small>
                        </button>
                        {open === key && (listView === 'rows'
                            ? <div className="rd-qc-children">{visible.map(item => <button {...common(item)} key={item.id} className="rd-qc-row">
                                <span className="rd-qc-star">{star(item)}</span><span className="rd-qc-name">{time(item.capturedAt)}</span><small>{label(item)}</small>
                            </button>)}</div>
                            : <div className="rd-qc-gallery">
                                {visible.map(item => <button {...common(item)} key={item.id} className="rd-qc-card">
                                    {item.image ? <img src={address(item, '/image')} alt="" loading="lazy"/> : <span className="rd-qc-noimage">그림 없음</span>}
                                    <span className="rd-qc-name">{star(item)}{label(item)}</span><small>{time(item.capturedAt)}</small>
                                </button>)}
                                {items.length > PAGE && <button type="button" {...ui('rd.code-qa.more', name)} className="rd-qc-more" aria-expanded={all} onClick={() => setFull(all ? full.filter(item => item !== key) : [...full, key])}>{all ? '접기' : `⋯ 더보기 (${items.length - PAGE})`}</button>}
                            </div>)}
                    </div>;
                })}
            </div>
            <div className="rd-qc-foot">
                <button type="button" {...ui('rd.code-qa.add-design')} disabled={busy || !design || !selected} title={selected ? 'Design에서 보고 있는 프레임을 이 화면의 명세로 넣습니다. Figma 명세는 Design에서 먼저 여세요.' : '먼저 화면의 캡처를 고르세요.'} onClick={() => void addDesign()}>+ 명세</button>
                <button type="button" {...ui('rd.code-qa.report')} aria-pressed={report} title="CLI qa compare가 만든 리포트 폴더 보기" onClick={() => setReport(!report)}>리포트 폴더</button>
            </div>
        </aside>
        {home ? <main className="rd-qc-main">{home}</main> : report ? <main className="rd-qc-report"><QaView/></main> : <>
            <main {...ui('rd.code-qa.compare')} className="rd-qc-main">
                <header {...ui('rd.code-qa.compare.header')} className="rd-qc-head">
                    <div className="rd-qc-bar">
                        <div role="group" aria-label="비교 대상" className="rd-qc-tabs">{MODES.map(([id, label]) => <button key={id} type="button" {...ui('rd.code-qa.mode', id)} aria-pressed={paired?.mode === id} disabled={!selected} onClick={() => { setMode(id); setOtherId(null); }}>{label}</button>)}</div>
                        {paired && <>
                            <div role="group" aria-label="Golden 쪽" className="rd-qc-tabs rd-qc-side"><span>★ Golden</span>{SIDES[paired.mode].map(([id, label]) => <button key={id} type="button" {...ui('rd.code-qa.side', id)} aria-pressed={choice[paired.mode] === id} disabled={!paired.golden} onClick={() => chooseSide(id)}>{label}</button>)}</div>
                            <select {...ui('rd.code-qa.other')} aria-label="비교할 상대" value={paired.other?.id ?? ''} disabled={!paired.others.length} onChange={event => setOtherId(event.target.value)}>
                                {!paired.others.length && <option value="">상대 없음</option>}
                                {paired.others.map(item => <option key={item.id} value={item.id}>{caption(item)}</option>)}
                            </select>
                        </>}
                    </div>
                    <div className="rd-qc-bar">
                        <div role="group" aria-label="보기" className="rd-qc-tabs">{VIEWS.map(([id, label]) => <button key={id} type="button" {...ui('rd.code-qa.view', id)} aria-pressed={view === id} disabled={!pair?.golden} onClick={() => setView(id)}>{label}</button>)}</div>
                        {view === 'overlay' && pair?.golden && <label className="rd-qa-opacity">Golden <input {...ui('rd.code-qa.opacity')} type="range" min="0" max="1" step="0.05" value={opacity} onChange={event => setOpacity(Number(event.target.value))} aria-label="Golden 불투명도"/></label>}
                        {selected && <div className="rd-qc-tools"><button type="button" {...ui('rd.code-qa.delete')} disabled={busy || marked === selected.id} title="왼쪽에서 고른 캡처의 이 PC 보관본만 지웁니다." onClick={remove}>지우기</button></div>}
                    </div>
                </header>
                <div {...ui('rd.code-qa.compare.stage')} className="rd-qc-stage">
                    {error && <p className="rd-qa-error" role="alert">{error}</p>}
                    {!selected && <p className="rd-qa-empty">왼쪽에서 화면과 캡처를 고르세요. 명세(+ 명세)가 있으면 명세를, 없으면 다른 브랜치의 캡처를 Golden으로 대조합니다.</p>}
                    {pair?.golden && view === 'side' && <div className="rd-qc-pair">
                        <figure><figcaption>★ Golden · {caption(pair.golden.meta)}</figcaption><Shot capture={pair.golden} result={result} side="before" selected={change} minor={minor} onPick={setChange}/></figure>
                        <figure><figcaption>대상 · {caption(pair.selected.meta)}</figcaption><Shot capture={pair.selected} result={result} side="after" selected={change} minor={minor} onPick={setChange}/></figure>
                    </div>}
                    {pair && !(pair.golden && view === 'side') && <Shot capture={pair.selected} result={result} side="after" selected={change} minor={minor} over={view === 'overlay' ? pair.golden ?? undefined : undefined} opacity={opacity} onPick={setChange}/>}
                </div>
            </main>
        </>}
            {(home || !report) && <aside {...ui('rd.code-qa.changes')} className="rd-qc-right" aria-label="Golden과 다른 점">
                <div className="rd-qc-bar"><strong>문제</strong><label className="rd-qa-minor"><input {...ui('rd.code-qa.minor')} type="checkbox" checked={minor} onChange={event => setMinor(event.target.checked)}/>약한 차이</label></div>
                <div ref={changeList} className="rd-qc-changes">
                    {paired && !paired.golden && <p className="rd-help">{paired.mode === 'spec' ? '이 화면에는 명세가 없습니다. Design에서 명세 프레임을 고른 뒤 「+ 명세」를 누르세요.' : '비교할 다른 캡처가 없습니다. 다른 브랜치에서 캡처해 수집하세요.'}</p>}
                    {result && !result.comparable && <p className="rd-qa-error" role="alert">비교하지 못했습니다. {result.environmentIssues.join(' ')}</p>}
                    {result?.comparable && <>
                        <p className="rd-qa-summary">{result.summary.changes ? `변경 ${result.summary.changes}` : 'Golden과 같습니다.'} · 약한 차이 {result.summary.minor}</p>
                        {result.environmentIssues.map(issue => <p key={issue} className="rd-qc-note">{issue}</p>)}
                        {result.summary.changes > 0 && <button type="button" {...ui('rd.code-qa.reproduce')} className="rd-qc-reproduce" title="두 화면을 편집할 수 있는 프레임으로 다시 그립니다(근사). 다른 객체가 선택된 채 열립니다." onClick={() => onReproduce(pair!.golden!.record, pair!.selected.record, result)}>Design에서 재현</button>}
                        {groupByRegion(shown).map(([region, items]) => <section key={region} className="rd-qa-region"><h3>{region} <span>{items.length}</span></h3>
                            {items.map(item => <button key={item.id} type="button" {...ui('rd.code-qa.change', item.id)} className={'rd-qa-change is-' + changeTone(item)} aria-pressed={change === item.id} onClick={() => setChange(item.id)}>
                                <span className="rd-qa-change-id">{item.id}</span><span className="rd-qa-change-label">{item.label}</span><span className="rd-qa-change-what">{describeChange(item)}</span>{change === item.id && item.rule && <span className="rd-qa-change-rule">{item.rule}</span>}
                            </button>)}
                        </section>)}
                    </>}
                </div>
            </aside>}
    </div>;
}
