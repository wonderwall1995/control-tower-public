import { useEffect, useState, useMemo, useRef } from 'react';
import { ref, workbench, type FileRef, type Workbench } from '../workbench/api';
import { recordActivity } from './activity';
import { RightResizer } from '../rightSidebar';
import { gaps, merge, slice, type Board, type Part, type Range } from './board';
import { carve, isForm, linkLines } from './marks';
import { Relations } from './Relations';
import { addParts, browserParts, makePart } from './pieces';
import { bp, useBoundaries, useLayer } from './useBoard';
import { PieceList } from './PieceList';
import { CoveragePanel } from './CoveragePanel';
import './assembly.css';

export type Report = {
  language: string;
  errors: string[];
  warnings: string[];
  missing: string[];
  identical: boolean;
};
type Props = {
  file: FileRef;
  code: string;
  range: Range;
  setRange: (range: Range) => void;
  board: Board;
  save: (board: Board) => void;
  error: string;
  open: (path: string) => void;
  assembled: boolean;
  showAssembly: (show: boolean) => void;
  archived: boolean;
};

function title(part: Part) {
  return part.label || part.path.split('/').at(-1) + ' · ' + part.start + '–' + part.end;
}

/** The lower header row: the remote's state. Choosing a repository or branch pulls it (DEC-0081), so nothing is loaded here. */
function Remote({ space, archived }: { space: Workbench; archived: boolean }) {
  // undefined: asking, '': the remote could not be read.
  const [head, setHead] = useState<string>();
  useEffect(() => {
    if (archived) return;
    let live = true;
    bp<{ head?: string }>('branches', { id: space.id })
      .then((data) => { if (live) setHead(data.head ?? ''); })
      .catch(() => { if (live) setHead(''); });
    return () => { live = false; };
  }, [space.id, space.commit, archived]);
  const state = archived ? '이전 커밋 ' + space.commit.slice(0, 8)
    : head === undefined ? '원격 확인 중…'
    : !head ? '원격을 확인하지 못했습니다'
    : head !== space.commit ? '새 커밋 ' + head.slice(0, 8) + ' · 저장소를 다시 고르면 받습니다'
    : space.branch + ' · 최신';
  return (
    <div className="bp-remote" role="status" data-ui-id="blue-print.right.tools" data-ui-info="원격 브랜치 상태">
      <span title={state}>{state}</span>
    </div>
  );
}

export function AssemblyPanel({
  file,
  code,
  range,
  setRange,
  board,
  save,
  error: saveError,
  open,
  assembled,
  showAssembly,
  archived,
}: Props) {
  const [tab, setTab] = useState<'parts' | 'check' | 'coverage'>('parts');
  const [label, name] = useState('');
  const [note, comment] = useState('');
  const [report, setReport] = useState<Report>();
  const [error, tell] = useState('');
  const [busy, setBusy] = useState(false);
  const [after, setAfter] = useState(-1);
  useEffect(() => {
    if (after > board.parts.length) setAfter(-1);
  }, [after, board.parts.length]);
  const [useDraft, chooseDraft] = useState(!!board.target);
  const source = useMemo(() => code.replace(/\r\n?/g, '\n').split('\n'), [code]);
  const { pending, layer } = useLayer(board, file.space);
  const boundaries = useBoundaries(file.space, file.path, code);
  const target = useDraft && board.target && file.space.files.includes(board.target) ? board.target : file.path;
  const parts = useDraft && target === board.target ? board.parts : [];
  const canAdd =
    !!code &&
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start > 0 &&
    range.end >= range.start &&
    range.end <= source.length;
  // Where this file's pieces sit in the commit being viewed.
  const held: Range[] = !pending
    ? board.library.filter((p) => p.path === file.path && p.state !== 'gone')
    : [
        ...(layer?.changes.filter((c) => c.status !== 'gone' && [...board.library, ...board.draft.parts].some((p) => p.id === c.id && p.path === file.path)) ?? []),
        ...(board.draft.commit === file.space.commit ? board.draft.parts.filter((p) => p.path === file.path) : []),
      ];
  // Import lines join files; they are never a piece and never missing.
  const links = useMemo(() => linkLines(file.path, code), [file.path, code]);
  const missing = held.length && code ? gaps(code, [...held, ...[...links].map((n) => ({ start: n, end: n }))], boundaries) : [];
  const old = !board.library.length && !board.draft.parts.length ? browserParts(file.space) : [];
  const signature = JSON.stringify([file.space.id, file.space.commit, target, parts.map((p) => [p.path, p.start, p.end])]);
  useEffect(() => {
    setReport(undefined);
    tell('');
    setBusy(false);
  }, [signature]);
  const analysisRef = useRef(signature);
  analysisRef.current = signature;

  function create(items: Part[]) {
    const next = addParts(board, file.space.commit, items);
    if (typeof next === 'string') return tell(next);
    tell('');
    save(next);
  }
  function capture() {
    const runs = carve(code, range, links);
    const skipped = [...links].filter((n) => n >= range.start && n <= range.end).length;
    if (!runs.length) return tell('연결(import) 줄은 파편으로 만들지 않습니다.');
    create(runs.map((run, i) => makePart(file.space, file.path, run, code, label.trim() + (i ? ' (' + (i + 1) + ')' : ''), note.trim())));
    if (skipped) tell('연결(import) ' + skipped + '행은 빼고 보관했습니다.');
    name('');
    comment('');
  }
  const fromGap = (gap: Range) =>
    makePart(file.space, file.path, gap, code, (source[gap.start - 1].trim() || file.path.split('/').at(-1)!).slice(0, 60));
  function show(part: { path: string; start: number; end: number }) {
    if (!file.space.files.includes(part.path)) return;
    showAssembly(false);
    if (part.path === file.path) return setRange({ start: part.start, end: part.end });
    open(part.path);
    // Opening a file resets the selection, so select after it.
    setTimeout(() => setRange({ start: part.start, end: part.end }), 300);
  }
  function switchTo(next: string, items: Part[]) {
    const saved = board.saved.filter((item) => item.target !== next && item.target !== board.target);
    if (board.target && board.target !== next) saved.push({ target: board.target, parts: board.parts });
    save({ ...board, saved, target: next, parts: items });
    chooseDraft(true);
    showAssembly(true);
    setAfter(-1);
  }
  function start(full: boolean) {
    const previous = board.target === file.path ? board.parts : board.saved.find((item) => item.target === file.path)?.parts;
    if (previous?.length && !window.confirm('현재 조립 순서를 새 파일로 교체할까요? 보관한 파편은 유지됩니다.')) return;
    const whole = makePart(file.space, file.path, { start: 1, end: source.length }, code, '원본 전체');
    switchTo(file.path, full ? [whole] : []);
  }
  function insert(part: Part) {
    if (!board.target || board.parts.length >= 100) return tell('조립본을 먼저 시작하세요.');
    const next = [...board.parts];
    next.splice(after < 0 ? next.length : after, 0, part);
    save({ ...board, parts: next });
    setAfter(-1);
    showAssembly(true);
    chooseDraft(true);
  }
  function splitAt(line: number) {
    let offset = 0;
    const next = [...board.parts];
    const index = next.findIndex((part) => {
      const count = part.end - part.start + 1;
      if (line > offset && line < offset + count) return true;
      offset += count;
      return false;
    });
    if (index < 0 || next.length >= 100) return;
    const part = next[index], count = line - offset;
    next.splice(
      index,
      1,
      { ...part, end: part.start + count - 1, code: slice(part.code, { start: 1, end: count }) },
      { ...part, id: crypto.randomUUID(), start: part.start + count, code: slice(part.code, { start: count + 1, end: part.end - part.start + 1 }) },
    );
    save({ ...board, parts: next });
    setAfter(index + 1);
  }
  function move(index: number, offset: number) {
    const next = [...board.parts];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    save({ ...board, parts: next });
  }
  function accept() {
    if (!layer || !window.confirm('새 층을 기준에 합칠까요? 바뀐 코드의 TC 연결은 재확인 대상이 됩니다.')) return;
    save(merge(board, layer.changes, file.space.commit, new Date().toISOString()));
  }
  function freshPart(f: { path: string; start: number; end: number; code: string }) {
    const lines = f.code.split('\n');
    const part = makePart(file.space, f.path, { start: 1, end: lines.length }, f.code, (lines.find((l) => l.trim()) ?? f.path).trim().slice(0, 60));
    create([{ ...part, start: f.start, end: f.end }]);
  }
  async function check() {
    setBusy(true);
    tell('');
    try {
      const result = await workbench<Report>('analyze', {
        ...ref(file),
        path: target,
        fragments: parts.map(({ path, start, end }) => ({ path, start, end })),
      });
      if (analysisRef.current === signature) {
        setReport(result);
        recordActivity(file.space, 'check', target);
      }
    } catch (e) {
      if (analysisRef.current === signature) tell((e as Error).message);
    } finally {
      if (analysisRef.current === signature) setBusy(false);
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([board.parts.map((p) => p.code).join('\n')], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = board.target.split('/').at(-1)!;
    a.click();
    recordActivity(file.space, 'download', board.target);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const different = layer?.changes.filter((c) => c.status !== 'same') ?? [];
  return (
    <aside className="bp-right" data-ui-id="blue-print.right" data-ui-info="파편, 정합성과 커버리지">
      <RightResizer id="blue-print.right.resize" />
      <div className="bp-side-tabs" data-ui-id="blue-print.right.header" data-ui-info="파편·정합성·커버리지 탭">
        {(['parts', 'check', 'coverage'] as const).map((key) => (
          <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
            {{ parts: '파편', check: '정합성', coverage: '커버리지' }[key]}
          </button>
        ))}
      </div>
      <Remote space={file.space} archived={archived} />
      {saveError && <p className="bp-error" role="alert">{saveError}</p>}
      {tab === 'coverage' ? (
        <CoveragePanel board={board} show={show} />
      ) : (
        <div className="bp-inspector">
          {tab === 'parts' ? (
            <>
              {error && <p role="alert">{error}</p>}
              {old.length > 0 && (
                <section>
                  <button onClick={() => create(old)}>브라우저에 남은 파편 {old.length}개 가져오기</button>
                </section>
              )}
              {pending && (
                <section data-ui-id="blue-print.layer" data-ui-info="기준 커밋 뒤의 새 변경 층">
                  <strong>새 층 · {board.base.slice(0, 8)} → {file.space.commit.slice(0, 8)}</strong>
                  {!layer ? <small>대조 중…</small> : (
                    <>
                      <small>
                        그대로 {layer.changes.length - different.length} · 변경 {different.filter((c) => c.status === 'changed').length} ·
                        사라짐 {different.filter((c) => c.status === 'gone').length} · 새 코드 {layer.fresh.length} · 새 파편 {board.draft.parts.length}
                      </small>
                      {!layer.based && <small>기준 커밋의 원본이 없는 파일은 새 코드를 찾지 못했습니다.</small>}
                      {different.map((c) => {
                        const part = [...board.library, ...board.draft.parts].find((p) => p.id === c.id);
                        if (!part) return null;
                        return (
                          <button key={c.id} disabled={c.status === 'gone'} onClick={() => show({ path: part.path, start: c.start, end: c.end })}>
                            {c.status === 'gone' ? '사라짐' : '변경'} · {title(part)}
                          </button>
                        );
                      })}
                      {layer.fresh.map((f) => (
                        <div key={f.path + f.start} className="bp-row">
                          <button title={f.path} onClick={() => show(f)}>새 코드 · {f.path.split('/').at(-1)} {f.start}–{f.end}</button>
                          <button onClick={() => freshPart(f)}>파편 만들기</button>
                        </div>
                      ))}
                      {archived ? <small>이전 커밋을 보는 중이라 합치지 않습니다.</small>
                        : <button className="bp-primary" onClick={accept}>기준에 합치기</button>}
                    </>
                  )}
                </section>
              )}
              <section>
                <strong>{file.path.split('/').at(-1)} · {range.start}–{range.end}행</strong>
                <div className="bp-row bp-range">
                  <label>
                    시작 줄
                    <input type="number" value={range.start} min={1} max={source.length}
                      onChange={(e) => setRange({ ...range, start: +e.target.value })} />
                  </label>
                  <label>
                    끝 줄
                    <input type="number" value={range.end} min={1} max={source.length}
                      onChange={(e) => setRange({ ...range, end: +e.target.value })} />
                  </label>
                </div>
                <label>
                  파편 이름
                  <input maxLength={100} value={label} placeholder="예. 금액 범위 검증" onChange={(e) => name(e.target.value)} />
                </label>
                <label>
                  병행 문서
                  <textarea rows={2} maxLength={20000} value={note} onChange={(e) => comment(e.target.value)} />
                </label>
                {[...links].some((n) => n >= range.start && n <= range.end) && (
                  <small>선택한 곳에 연결(import) 줄이 있습니다. 그 줄은 파편에 넣지 않습니다.</small>
                )}
                <button className="bp-primary" disabled={!canAdd || !label.trim() || assembled} onClick={capture}>
                  선택 구간 보관
                </button>
                {assembled && <button onClick={() => showAssembly(false)}>원본에서 구간 선택</button>}
              </section>
              {missing.length > 0 && !assembled && (
                <section data-ui-id="blue-print.gaps" data-ui-info="이 파일에서 파편에 빠진 코드">
                  <strong>빠진 코드 · {missing.length}곳</strong>
                  <small>파편으로 만들까요?</small>
                  {missing.map((gap) => (
                    <div key={gap.start} className="bp-row">
                      <button onClick={() => setRange(gap)}>{gap.start}–{gap.end}{isForm(file.path, code, gap) ? ' · 양식' : ''} · {source[gap.start - 1]?.trim().slice(0, 40)}</button>
                      <button onClick={() => create([fromGap(gap)])}>만들기</button>
                    </div>
                  ))}
                  {missing.length > 1 && <button onClick={() => create(missing.map(fromGap))}>모두 만들기</button>}
                </section>
              )}
              <section>
                <strong>조립본</strong>
                {pending && <small>새 층을 합친 뒤 조립본을 고칠 수 있습니다.</small>}
                <div className="bp-row">
                  <button disabled={!code || pending} onClick={() => start(true)}>현재 파일로 시작</button>
                  <button disabled={!code || pending} onClick={() => start(false)}>빈 조립본</button>
                </div>
                {board.target && (
                  <>
                    <select
                      aria-label="조립 파일"
                      value={board.target}
                      disabled={pending}
                      onChange={(e) => {
                        const item = board.saved.find((a) => a.target === e.target.value);
                        if (item) switchTo(item.target, item.parts);
                      }}
                    >
                      <option value={board.target}>{board.target}</option>
                      {board.saved.map((item) => <option key={item.target}>{item.target}</option>)}
                    </select>
                    <div className="bp-row">
                      <button aria-pressed={assembled} onClick={() => showAssembly(!assembled)}>
                        {assembled ? '원본 보기' : '조립본 보기'}
                      </button>
                      <button disabled={!board.parts.length} onClick={download}>코드 저장</button>
                      {assembled && !pending && (
                        <button
                          disabled={range.end >= board.parts.map((p) => p.code.split('\n').length).reduce((a, b) => a + b, 0)}
                          onClick={() => splitAt(range.end)}
                        >
                          {range.end}행 뒤 나누기
                        </button>
                      )}
                    </div>
                    {board.parts.map((part, i) => (
                      <div key={part.id + ':' + i} className="bp-part">
                        <button onClick={() => open(part.path)} title={part.path}>{title(part)}</button>
                        <small>{part.path} · {part.start}–{part.end}</small>
                        <div className="bp-row">
                          <button aria-label="위로" disabled={!i || pending} onClick={() => move(i, -1)}>↑</button>
                          <button aria-label="아래로" disabled={i === board.parts.length - 1 || pending} onClick={() => move(i, 1)}>↓</button>
                          <button disabled={pending} onClick={() => save({ ...board, parts: board.parts.filter((_, j) => i !== j) })}>빼기</button>
                        </div>
                      </div>
                    ))}
                    <select aria-label="삽입 위치" value={after} onChange={(e) => setAfter(+e.target.value)}>
                      <option value={-1}>맨 뒤에 붙이기</option>
                      <option value={0}>맨 앞에 붙이기</option>
                      {board.parts.map((part, i) => <option value={i + 1} key={i}>{title(part)} 뒤</option>)}
                    </select>
                  </>
                )}
              </section>
              <Relations key={file.path} file={file} show={show} />
              <PieceList space={file.space} board={board} save={save} show={show} insert={pending ? undefined : insert} />
            </>
          ) : (
            <>
              <select
                aria-label="검사 대상"
                value={useDraft && board.target ? 'draft' : 'source'}
                onChange={(e) => chooseDraft(e.target.value === 'draft')}
              >
                <option value="source">현재 파일</option>
                {board.target && <option value="draft">조립본</option>}
              </select>
              <small>{target}</small>
              <button
                className="bp-primary"
                disabled={busy || !!(useDraft && board.target && !parts.length)}
                onClick={check}
              >
                {busy ? '분석 중…' : '분석 실행'}
              </button>
              {error && <p role="alert">{error}</p>}
              {report && (
                <>
                  <strong>
                    {report.language} · {report.identical ? '원본과 동일' : '원본과 다름'}
                  </strong>
                  {report.language === 'JS/TS' ? (
                    <p>{report.errors.length ? '구문 오류 ' + report.errors.length + '건' : '구문 오류 없음'}</p>
                  ) : (
                    <p>구문 검증 미지원 · 명시된 경로만 확인</p>
                  )}
                  {report.errors.map((msg, i) => (
                    <p key={i} className="bp-error">
                      {msg}
                    </p>
                  ))}
                  {report.warnings.length > 0 && <strong>검토할 항목</strong>}
                  {report.warnings.map((msg, i) => (
                    <p key={i}>{msg}</p>
                  ))}
                  {report.missing.length > 0 && (
                    <details>
                      <summary>미해석 참조 {report.missing.length}</summary>
                      {report.missing.map((m) => (
                        <p key={m}>{m}</p>
                      ))}
                    </details>
                  )}
                  <small>정적 분석 결과 · 실행 및 타입 검사는 별도</small>
                </>
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
