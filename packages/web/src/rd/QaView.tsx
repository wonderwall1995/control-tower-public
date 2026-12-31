import { useEffect, useMemo, useRef, useState } from 'react';
import { INTENT_NAMES, changeBoxes, changeTone, describeChange, groupByIntent, groupByRegion, readQaBundle } from './qaBundle.ts';
import type { QaBundle, QaView as View } from './qaBundle.ts';
import { ui } from './ui.ts';
import { recordRun } from '../runs.ts';

const VIEWS: { id: View; label: string; help: string }[] = [
    { id: 'after', label: 'PR', help: 'PR 화면' },
    { id: 'before', label: '이전', help: '이전 화면(기준 화면)' },
    { id: 'overlay', label: '겹쳐 보기', help: 'PR 화면 위에 이전 화면을 반투명하게' },
    { id: 'diff', label: '차이', help: '픽셀 차이 이미지(빨강)' },
];
const SCALES = [0.5, 0.75, 1];

/** QA 화면(읽기 전용): qa compare 리포트 폴더를 열어 이전·PR 화면을 겹쳐 보고 변경 목록으로 요소를 찾는다. */
export function QaView() {
    const input = useRef<HTMLInputElement>(null);
    const stage = useRef<HTMLDivElement>(null);
    const [bundle, setBundle] = useState<QaBundle<File> | null>(null);
    const [error, setError] = useState('');
    const [screenIndex, setScreenIndex] = useState(0);
    const [view, setView] = useState<View>('overlay');
    const [opacity, setOpacity] = useState(0.5);
    const [scale, setScale] = useState(0.75);
    const [minor, setMinor] = useState(false);
    const [selected, setSelected] = useState<string | null>(null);
    /** 목록·상자 기준: 회귀(이전→PR) 또는 기획 대비 */
    const [lens, setLens] = useState<'regression' | 'intent'>('regression');
    const [size, setSize] = useState<{ w: number; h: number } | null>(null);
    useEffect(() => { input.current?.setAttribute('webkitdirectory', ''); }, []);

    const screen = bundle?.screens[screenIndex];
    const result = screen?.entry.result;
    const intent = screen?.entry.intent;
    const intentLens = lens === 'intent' && Boolean(intent);
    const urls = useMemo(() => {
        const images = screen?.images ?? {};
        return { before: images.before ? URL.createObjectURL(images.before) : null, after: images.after ? URL.createObjectURL(images.after) : null, diff: images.diff ? URL.createObjectURL(images.diff) : null };
    }, [screen]);
    useEffect(() => () => { for (const url of Object.values(urls)) if (url) URL.revokeObjectURL(url); }, [urls]);
    useEffect(() => { setSelected(null); setSize(null); }, [screenIndex, bundle]);
    useEffect(() => setSelected(null), [lens]);

    const dpr = (view === 'before' ? result?.before.devicePixelRatio : result?.after.devicePixelRatio) ?? 1;
    const boxes = useMemo(() => result ? changeBoxes(result, minor, view === 'before' ? 'before' : 'after') : [], [result, minor, view]);
    const changes = useMemo(() => result ? result.changes.filter(change => minor || change.severity === 'change') : [], [result, minor]);
    useEffect(() => {
        if (selected)
            stage.current?.querySelector('[data-change="' + selected + '"]')?.scrollIntoView({ block: 'center', inline: 'center' });
    }, [selected]);

    const open = (files: FileList | null) => {
        if (!files || files.length === 0)
            return;
        const list = Array.from(files).map(file => ({ path: file.webkitRelativePath || file.name, file }));
        // Recorded as an RD run (REQ-0023): RD has no server API of its own.
        recordRun('rd', { kind: 'QA 리포트 열기', title: 'QA 리포트 열기', target: list[0]?.path.split('/')[0] ?? '', detail: { files: list.length } }, () => readQaBundle(list, file => file.text())).then(next => { setBundle(next); setScreenIndex(0); setError(''); }, (reason: unknown) => setError(reason instanceof Error ? reason.message : '리포트를 읽지 못했습니다.'));
    };
    const shown = view === 'before' ? urls.before : view === 'diff' ? urls.diff : urls.after;
    const width = size ? size.w / dpr : Math.max(1, ...boxes.map(box => box.x + box.w));
    const height = size ? size.h / dpr : Math.max(1, ...boxes.map(box => box.y + box.h));

    return <section {...ui('rd.qa')} className="rd-qa-view" aria-label="QA 보기">
        <div {...ui('rd.qa.bar')} className="rd-qa-bar">
            <button {...ui('rd.qa.open')} className="rd-qa-open" onClick={() => input.current?.click()}>리포트 폴더 열기</button>
            <input ref={input} type="file" multiple hidden aria-label="QA 리포트 폴더" onChange={event => { open(event.target.files); event.target.value = ''; }}/>
            {bundle && <div role="tablist" aria-label="화면" className="rd-qa-screens">{bundle.screens.map((item, index) => <button key={item.name} {...ui('rd.qa.screen', item.name)} role="tab" aria-selected={index === screenIndex} onClick={() => setScreenIndex(index)}>{item.name}<span className="rd-qa-count">{item.entry.result ? item.entry.result.summary.changes : '–'}</span></button>)}</div>}
            {result && <>
                <div {...ui('rd.qa.view')} role="group" aria-label="보기" className="rd-qa-views">{VIEWS.map(item => <button key={item.id} aria-pressed={view === item.id} title={item.help} disabled={(item.id === 'diff' && !urls.diff) || (item.id !== 'diff' && !urls[item.id === 'overlay' ? 'after' : item.id] && Boolean(urls.after || urls.before))} onClick={() => setView(item.id)}>{item.label}</button>)}</div>
                {view === 'overlay' && <label className="rd-qa-opacity">이전 화면 <input {...ui('rd.qa.opacity')} type="range" min="0" max="1" step="0.05" value={opacity} onChange={event => setOpacity(Number(event.target.value))} aria-label="이전 화면 불투명도"/></label>}
                <select {...ui('rd.qa.scale')} aria-label="QA 확대 비율" value={scale} onChange={event => setScale(Number(event.target.value))}>{SCALES.map(value => <option key={value} value={value}>{Math.round(value * 100)}%</option>)}</select>
                <label className="rd-qa-minor"><input {...ui('rd.qa.minor')} type="checkbox" checked={minor} onChange={event => setMinor(event.target.checked)}/>약한 차이</label>
            </>}
        </div>
        {error && <p role="alert" className="rd-qa-error">{error}</p>}
        {!bundle && !error && <div className="rd-qa-empty"><p>디자인 회귀 리포트를 엽니다.</p><p className="rd-help">`control-tower-rd qa compare`가 쓴 리포트 폴더(report.json, screens/)를 선택하세요. 이전·PR 화면을 겹쳐 보고 변경 목록에서 요소를 찾을 수 있습니다.</p></div>}
        {screen && !result && <div className="rd-qa-empty"><p>{screen.entry.message ?? '비교 결과가 없습니다.'}</p></div>}
        {result && <div className="rd-qa-body">
            <div {...ui('rd.qa.stage')} ref={stage} className="rd-qa-stage">
                <div className="rd-qa-canvas" style={{ width: width * scale, height: height * scale }}>
                    <div className="rd-qa-layer" style={{ width, height, transform: 'scale(' + scale + ')' }}>
                        {shown ? <img src={shown} alt={(VIEWS.find(item => item.id === view)?.help ?? '') + ' ' + screen.name} style={{ width }} onLoad={event => setSize({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}/> : <p className="rd-help">스크린샷이 없습니다. 상자만 표시합니다.</p>}
                        {view === 'overlay' && urls.before && <img className="rd-qa-before" src={urls.before} alt={'이전 화면 ' + screen.name} style={{ width, opacity }}/>}
                        {view !== 'diff' && intentLens && intent!.items.filter(item => item.box && (minor || item.category !== 'outside-intent')).map(item => <div key={item.id} {...ui('rd.qa.intent-box', item.id)} data-change={item.id} className={'rd-qa-box is-intent-' + item.category + (item.box!.side === 'intent' ? ' is-other' : '') + (selected === item.id ? ' is-selected' : '')} style={{ left: item.box!.x, top: item.box!.y, width: item.box!.w, height: item.box!.h }} title={INTENT_NAMES[item.category] + ' · ' + item.change.label + ' · ' + describeChange(item.change) + (item.expected !== undefined ? ' · 기획 ' + String(item.expected) : '')} onClick={() => setSelected(item.id)}/>)}
                        {view !== 'diff' && !intentLens && boxes.map(box => <div key={box.change.id} {...ui('rd.qa.box', box.change.id)} data-change={box.change.id} className={'rd-qa-box is-' + changeTone(box.change) + (box.side !== (view === 'before' ? 'before' : 'after') ? ' is-other' : '') + (selected === box.change.id ? ' is-selected' : '')} style={{ left: box.x, top: box.y, width: box.w, height: box.h }} title={box.change.id + ' ' + box.change.label + ' · ' + describeChange(box.change)} onClick={() => setSelected(box.change.id)}/>)}
                    </div>
                </div>
            </div>
            <aside {...ui('rd.qa.list')} className="rd-qa-list" aria-label="변경 목록">
                {intent && <div {...ui('rd.qa.lens')} role="tablist" aria-label="목록 기준" className="rd-qa-lens"><button role="tab" aria-selected={!intentLens} onClick={() => setLens('regression')}>회귀</button><button role="tab" aria-selected={intentLens} onClick={() => setLens('intent')}>기획 대비</button></div>}
                {intentLens ? <>
                    <p className="rd-qa-summary">기획 「{intent!.frame}」 짝 {Math.round(intent!.coverage * 100)}% · 잘못됨 {intent!.summary.regressed} · 미반영 {intent!.summary['not-applied']} · 여전히 다름 {intent!.summary['still-off']} · 의도함 {intent!.summary.intended} · 기획 밖 {intent!.summary['outside-intent']}</p>
                    {groupByIntent(intent!.items, minor).map(([category, list]) => <section key={category} className="rd-qa-region"><h3>{INTENT_NAMES[category]} <span>{list.length}</span></h3>
                        {list.map(item => <button key={item.id} {...ui('rd.qa.intent', item.id)} className={'rd-qa-change is-intent-' + item.category} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>
                            <span className="rd-qa-change-id">{item.id}</span><span className="rd-qa-change-label">{item.change.label}</span><span className="rd-qa-change-what">{describeChange(item.change)}</span>{item.expected !== undefined && <span className="rd-qa-change-rule">기획 {String(item.expected)}</span>}{item.intent && <span className="rd-qa-change-rule">기획 요소 {item.intent}</span>}
                        </button>)}
                    </section>)}
                </> : <>
                <p className="rd-qa-summary">변경 {result.summary.changes} · 약한 차이 {result.summary.minor} · 추가 {result.summary.added} · 삭제 {result.summary.removed}{result.pixels?.comparable ? ' · 픽셀 ' + Math.round(result.pixels.ratio * 10000) / 100 + '%' : ''}</p>
                {groupByRegion(changes).map(([region, list]) => <section key={region} className="rd-qa-region"><h3>{region} <span>{list.length}</span></h3>
                    {list.map(change => <button key={change.id} {...ui('rd.qa.change', change.id)} className={'rd-qa-change is-' + changeTone(change)} aria-pressed={selected === change.id} onClick={() => setSelected(change.id)}>
                        <span className="rd-qa-change-id">{change.id}</span><span className="rd-qa-change-label">{change.label}</span><span className="rd-qa-change-what">{describeChange(change)}</span>{change.rule && <span className="rd-qa-change-rule">{change.rule}</span>}
                    </button>)}
                </section>)}
                </>}
            </aside>
        </div>}
    </section>;
}
