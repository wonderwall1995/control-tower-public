import { useEffect, useState } from 'react';
import type { Workbench } from '../workbench/api';
import { bundleText } from './marks';
import { areas, scopesOf, type Area, type Behavior, type Board, type Part } from './board';
import { amend, remove } from './pieces';
import { knownTc, readSource, useTcs } from './useBoard';

type Props = {
  space: Workbench;
  board: Board;
  save: (board: Board) => void;
  show: (part: Part) => void;
  insert?: (part: Part) => void;
};

/** Every piece of the repository, wherever it came from: document it, link TCs, delete it. */
export function PieceList({ space, board, save, show, insert }: Props) {
  const [picked, pick] = useState<string[]>([]);
  const [query, search] = useState('');
  const [scope, choose] = useState('');
  const tcs = useTcs();
  const all = [...board.draft.parts, ...board.library];
  const chosen = all.filter((p) => picked.includes(p.id));
  const joinable = chosen.length > 1 && chosen.every((p) => p.path === chosen[0].path);
  const shown = all.filter((p) =>
    (!scope || p.scopes.includes(scope)) && (p.label + ' ' + p.path).toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section data-ui-id="blue-print.pieces" data-ui-info="저장소의 전체 파편 관리">
      <strong>파편 · {shown.length}/{all.length}</strong>
      <div className="bp-row">
        <input aria-label="파편 검색" placeholder="이름, 경로 검색" value={query} onChange={(e) => search(e.target.value)} />
        <select aria-label="범위로 거르기" value={scope} onChange={(e) => choose(e.target.value)}>
          <option value="">전체 범위</option>
          {scopesOf(board).map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>
      {!tcs.ids && <button onClick={() => void tcs.load()}>TC 목록 불러오기</button>}
      {tcs.error && <p role="alert">{tcs.error}</p>}
      <datalist id="bp-tcs">{tcs.ids?.map((id) => <option key={id} value={id} />)}</datalist>
      <datalist id="bp-scopes">{scopesOf(board).map((s) => <option key={s} value={s} />)}</datalist>
      {chosen.length > 0 && (
        <div className="bp-row">
          <button disabled={!joinable} onClick={join}>선택한 {chosen.length}개 묶기</button>
          <button onClick={() => pick([])}>선택 해제</button>
          {!joinable && <small>{chosen.length < 2 ? '두 개 이상 고르세요.' : '같은 파일의 파편만 묶습니다.'}</small>}
        </div>
      )}
      {shown.filter((p) => !p.bundle).map(piece)}
      {[...new Map(shown.filter((p) => p.bundle).map((p) => [p.bundle!.id, p.bundle!])).values()].map((bundle) => {
        const members = all.filter((p) => p.bundle?.id === bundle.id);
        return (
          <Bundle key={bundle.id} space={space} commit={board.base} name={bundle.name} parts={members}
            split={() => save(members.reduce((next, p) => amend(next, p.id, ({ bundle: _, ...rest }) => rest), board))}>
            {members.map(piece)}
          </Bundle>
        );
      })}
    </section>
  );
  function join() {
    const id = chosen.find((p) => p.bundle)?.bundle?.id ?? crypto.randomUUID();
    const name = chosen.find((p) => p.bundle)?.bundle?.name ?? chosen[0].label;
    // Joining a bundled piece takes its whole bundle along.
    const members = all.filter((p) => picked.includes(p.id) || chosen.some((c) => c.bundle && p.bundle?.id === c.bundle.id));
    save(members.reduce((next, p) => amend(next, p.id, (old) => ({ ...old, bundle: { id, name } })), board));
    pick([]);
  }
  function piece(part: Part) {
    return (
      <div key={part.id} className="bp-pick">
        <input type="checkbox" aria-label={part.label + ' 묶기 선택'} checked={picked.includes(part.id)}
          onChange={(e) => pick(e.target.checked ? [...picked, part.id] : picked.filter((x) => x !== part.id))} />
        <Piece part={part} tcs={tcs.ids}
          draft={board.draft.parts.includes(part)}
          change={(next) => save(amend(board, part.id, next))}
          show={() => show(part)}
          insert={insert && !board.draft.parts.includes(part) ? () => insert(part) : undefined}
          drop={() => { if (window.confirm('"' + part.label + '" 파편을 삭제할까요? 조립본에서도 빠집니다.')) save(remove(board, part.id)); }}
        />
      </div>
    );
  }
}

/** Pieces of one file read as one: file order, blank rows kept, indentation lined up. The stored code is not changed. */
function Bundle({ space, commit, name, parts, split, children }: {
  space: Workbench;
  commit: string;
  name: string;
  parts: Part[];
  split: () => void;
  children: React.ReactNode;
}) {
  const [shown, show] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const path = parts[0].path;
  useEffect(() => {
    if (!shown) return;
    let live = true;
    void readSource(space, commit, path).then((code) => { if (live) setFile(code); });
    return () => { live = false; };
  }, [shown, space, commit, path]);
  return (
    <details className="bp-part bp-bundle" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>
        묶음 · {name}
        <small> {parts.length}개{parts.some((p) => p.unclear) ? ' · 해석 필요' : ''}</small>
      </summary>
      <small>{path}</small>
      <pre className="bp-bundle-code">{bundleText(parts, file)}</pre>
      <button onClick={split}>묶음 풀기</button>
      {children}
    </details>
  );
}

function Piece({ part, tcs, draft, change, show, insert, drop }: {
  part: Part;
  tcs?: string[];
  draft: boolean;
  change: (next: (part: Part) => Part) => void;
  show: () => void;
  insert?: () => void;
  drop: () => void;
}) {
  const behave = (id: string, patch: Partial<Behavior>) =>
    change((p) => ({ ...p, behaviors: p.behaviors.map((b) => (b.id === id ? { ...b, ...patch } : b)) }));
  return (
    <details className="bp-part">
      <summary>
        {part.label}
        <small> {part.area} · 동작 {part.behaviors.length}{draft ? ' · 새 층' : ''}{part.form ? ' · 양식' : ''}{part.unclear ? ' · 해석 필요' : ''}{part.state === 'changed' ? ' · 변경됨' : part.state === 'gone' ? ' · 코드 사라짐' : ''}</small>
      </summary>
      <button onClick={show} disabled={part.state === 'gone'}>{part.path} · {part.start}–{part.end}행</button>
      <small>
        추가 {part.added.commit.slice(0, 8)} · {part.added.at.slice(0, 10)}
        {part.updated && ' / 변경 ' + part.updated.commit.slice(0, 8) + ' · ' + part.updated.at.slice(0, 10)}
      </small>
      <label>이름
        <input key={part.label} defaultValue={part.label} maxLength={100}
          onBlur={(e) => { const label = e.target.value.trim(); if (label && label !== part.label) change((p) => ({ ...p, label })); }} />
      </label>
      <label>영역
        <select value={part.area} onChange={(e) => change((p) => ({ ...p, area: e.target.value as Area }))}>
          {areas.map((a) => <option key={a}>{a}</option>)}
        </select>
      </label>
      <Chips label="범위" list="bp-scopes" values={part.scopes} set={(scopes) => change((p) => ({ ...p, scopes }))} />
      <label>병행 문서
        <textarea key={part.note} rows={3} maxLength={20000} defaultValue={part.note}
          onBlur={(e) => { if (e.target.value !== part.note) change((p) => ({ ...p, note: e.target.value })); }} />
      </label>
      <label className="bp-check">
        <input type="checkbox" checked={!!part.form} onChange={(e) => change((p) => ({ ...p, form: e.target.checked }))} />
        양식 (동작 없는 선언 · 확인 대상에서 제외)
      </label>
      <label className="bp-check">
        <input type="checkbox" checked={!!part.unclear} onChange={(e) => change((p) => ({ ...p, unclear: e.target.checked }))} />
        해석 필요
      </label>
      {part.unclear && (
        <input aria-label="해석이 필요한 이유" placeholder="무엇이 애매한가요?" key={part.why} defaultValue={part.why} maxLength={500}
          onBlur={(e) => { if (e.target.value !== (part.why ?? '')) change((p) => ({ ...p, why: e.target.value })); }} />
      )}
      <strong>실제 동작</strong>
      {part.behaviors.map((behavior) => (
        <div key={behavior.id} className="bp-behavior">
          <input aria-label="동작" key={behavior.text} defaultValue={behavior.text} maxLength={2000}
            onBlur={(e) => { if (e.target.value !== behavior.text) behave(behavior.id, { text: e.target.value }); }} />
          <input aria-label="기획 근거" placeholder="기획 근거 (없으면 비움)" key={'s' + behavior.spec} defaultValue={behavior.spec} maxLength={2000}
            onBlur={(e) => { if (e.target.value !== behavior.spec) behave(behavior.id, { spec: e.target.value }); }} />
          <Chips label="TC" list="bp-tcs" values={behavior.tcs} set={(next) => behave(behavior.id, { tcs: next, stale: false })} />
          {tcs && behavior.tcs.filter((tc) => !knownTc(tcs, tc)).map((tc) => <small key={tc} className="bp-error">{tc} · TC 목록에 없음</small>)}
          {behavior.stale && behavior.tcs.length > 0 && (
            <button onClick={() => behave(behavior.id, { stale: false })}>코드가 바뀜 · TC 재확인 완료</button>
          )}
          <button onClick={() => change((p) => ({ ...p, behaviors: p.behaviors.filter((b) => b.id !== behavior.id) }))}>동작 삭제</button>
        </div>
      ))}
      <Add label="동작 추가" placeholder="예. 100만원 초과는 거절한다"
        add={(text) => change((p) => ({ ...p, behaviors: [...p.behaviors, { id: crypto.randomUUID(), text, spec: '', tcs: [] }] }))} />
      <div className="bp-row">
        {insert && <button onClick={insert}>조립본에 붙이기</button>}
        <button onClick={drop}>파편 삭제</button>
      </div>
    </details>
  );
}

function Add({ label, placeholder, list, add }: { label: string; placeholder: string; list?: string; add: (value: string) => void }) {
  const [value, set] = useState('');
  return (
    <form className="bp-row bp-add" onSubmit={(e) => { e.preventDefault(); if (value.trim()) { add(value.trim()); set(''); } }}>
      <input aria-label={label} placeholder={placeholder} list={list} value={value} maxLength={200} onChange={(e) => set(e.target.value)} />
      <button disabled={!value.trim()}>{label}</button>
    </form>
  );
}

function Chips({ label, list, values, set }: { label: string; list: string; values: string[]; set: (next: string[]) => void }) {
  return (
    <div className="bp-row">
      {values.map((value) => (
        <button key={value} title={value + ' 빼기'} onClick={() => set(values.filter((v) => v !== value))}>{value} ×</button>
      ))}
      <Add label={label + ' 연결'} placeholder={label} list={list} add={(value) => { if (!values.includes(value)) set([...values, value]); }} />
    </div>
  );
}
