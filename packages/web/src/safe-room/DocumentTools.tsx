import { toast } from '../toast';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { labels, type Category } from '@control-tower/shared/safe-room/catalog.ts';
import { formatMarkdown, preparePins, type Format, type Pin } from './formatMarkdown';
import type { Note } from './api';
import Modal from './Modal';

const tools = [
  ['bold', '굵게', 'M4 2h6a3.5 3.5 0 0 1 0 7H4V2m0 7h7a3.5 3.5 0 0 1 0 7H4V9'],
  ['italic', '기울임', 'M7 2h7M4 16h7M11 2 7 16'],
] as const;

type Props = {
  note?: Note | null; text: string; editing: boolean; readOnly: boolean; highlight: boolean;
  editor: RefObject<HTMLTextAreaElement | null>; reader: RefObject<HTMLElement | null>;
  toggle: () => void; toggleTags: () => void; update: (text: string) => void;
  pin: (pins: Pin[]) => void; notify: (message: string) => void;
};

const collapsedKey = 'safe-room.tools.collapsed';

export function DocumentTools(props: Props) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(collapsedKey) === 'true'; }
    catch { return false; }
  });
  const [headingsOpen, setHeadingsOpen] = useState(false);
  const headingGroup = useRef<HTMLDivElement>(null);
  const headingButton = useRef<HTMLButtonElement>(null);
  function fold() {
    setHeadingsOpen(false);
    setCollapsed(!collapsed);
    try { localStorage.setItem(collapsedKey, String(!collapsed)); }
    catch { /* The toggle still works for this session when storage is unavailable. */ }
  }
  useEffect(() => { setHeadingsOpen(false); }, [props.note?.path, props.editing]);
  useEffect(() => {
    if (!headingsOpen) return;
    const outside = (event: PointerEvent) => {
      if (!headingGroup.current?.contains(event.target as Node)) setHeadingsOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [headingsOpen]);
  const { note, text, editing, readOnly, highlight, reader, editor, toggle, toggleTags, update, pin, notify } = props;
  function format(command: Format) {
    const area = editor.current;
    if (!area) return;
    try {
      const next = formatMarkdown(text, area.selectionStart, area.selectionEnd, command);
      update(next.text);
      requestAnimationFrame(() => {
        if (editor.current !== area) return;
        area.focus();
        area.setSelectionRange(next.start, next.end);
      });
    } catch (error) { notify((error as Error).message); }
  }
  function prepare() {
    if (!note) return;
    const selection = getSelection();
    const root = reader.current;
    if (!selection || selection.isCollapsed || !root?.contains(selection.anchorNode) || !root.contains(selection.focusNode)) {
      notify('본문에서 핀으로 남길 문구를 먼저 선택하세요.');
      return;
    }
    const quote = selection.toString().replace(/\s+/g, ' ').trim();
    const start = selection.getRangeAt(0).startContainer;
    const heading = [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(h =>
      h.contains(start) || h.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
    const pins = preparePins(note, quote, heading?.id ?? '');
    if (!quote || pins.filter(p => p.origin === 'selection').length !== 1) {
      notify('한 구절 안에서 위치가 고유한 문구를 선택하세요.');
      return;
    }
    pin(pins);
  }
  const icon = (d: string) => <svg aria-hidden="true" viewBox="0 0 18 18"><path d={d}/></svg>;
  const unavailable = !note ? '문서 화면에서 문서를 열어 주세요.' : readOnly ? '읽기 전용 문서입니다.' : '';
  const formatting = unavailable || (!editing ? '편집 모드에서 사용할 수 있어요.' : '');
  const hint = (label: string, reason: string) => reason ? label + ' · ' + reason : label;
  return <div className="sr-document-tools" role="toolbar" aria-label="문서 도구" data-ui-id="safe-room.main.tools" data-ui-info="문서 편집·서식·태그 강조·핀" onMouseDown={e => e.preventDefault()}>
    <button type="button" className="sr-tools-fold" aria-expanded={!collapsed}
      aria-label={collapsed ? '위젯 펼치기' : '위젯 접기'} title={collapsed ? '위젯 펼치기' : '위젯 접기'}
      onClick={fold}>{icon('M6 3v12M12 3v12')}</button>
    {!collapsed && <>
    <span className="sr-tool" data-tip={hint('편집', unavailable)}>
      <button type="button" title={editing ? '읽기' : '편집'} aria-label={editing ? '읽기' : '편집'}
        aria-pressed={editing} disabled={!!unavailable} onClick={toggle}>
        {icon('M2 13 13 2l3 3L5 16H2zM10 5l3 3')}
      </button>
    </span>
    {tools.map(([id, label, d]) => <span key={id} className="sr-tool" data-tip={hint(label, formatting)}>
      <button type="button" title={label} aria-label={label}
        disabled={!!formatting} onClick={() => format(id)}>{icon(d)}</button>
    </span>)}
    <div className="sr-heading-group sr-tool" data-tip={hint("제목 수준", formatting)} ref={headingGroup}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setHeadingsOpen(false); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && headingsOpen) {
          event.preventDefault();
          event.stopPropagation();
          setHeadingsOpen(false);
          headingButton.current?.focus();
        }
      }}>
      <button ref={headingButton} type="button" title="제목 수준" aria-label="제목 수준"
        disabled={!note || !editing || readOnly} aria-expanded={headingsOpen}
        onClick={() => setHeadingsOpen(open => !open)}>{icon('M4 2v14M14 2v14M4 9h10')}</button>
      {headingsOpen && note && editing && !readOnly && <div className="sr-heading-options" role="group" aria-label="제목 수준 선택">
        {([1, 2, 3] as const).map(level => <button type="button" key={level} aria-label={'제목 ' + level}
          onClick={() => { setHeadingsOpen(false); format('h' + level as Format); }}>H{level}</button>)}
      </div>}
    </div>
    <span className="sr-tool" data-tip={hint('주석 처리', formatting)}>
      <button type="button" aria-label="주석 처리" title="주석 처리"
        disabled={!!formatting} onClick={() => format('comment')}>
        {icon('M2 15 7 3M13 4v9M9 6l8 5M9 11l8-5')}
      </button>
    </span>
    <span className="sr-tool" data-tip={hint('태그 강조', !note ? unavailable : '')}>
      <button type="button" title="태그 강조" aria-label="태그 강조" aria-pressed={highlight}
        disabled={!note} onClick={toggleTags}>{icon('M12 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM11 11l5 5')}</button>
    </span>
    <span className="sr-tool" data-tip={hint('Key-tagger용 핀', !note ? unavailable : editing ? '읽기 모드에서 문구를 선택하세요.' : '문서를 먼저 저장하세요.')}>
      <button type="button" title="Key-tagger용 핀" aria-label="Key-tagger용 핀" disabled={!note || editing || text !== note.text}
        onClick={prepare}>{icon('M6 2h6l-1 5 3 3v2H4v-2l3-3zM9 12v4')}</button>
    </span>
    </>}
  </div>;
}

export function PinDialog({ pins: found, saved, onSave, onClose }: {
  pins: Pin[]; saved: Pin[]; onSave: (path: string, pins: Pin[]) => Promise<void>; onClose: () => void;
}) {
  const key = (p: Pin) => p.origin + p.line + p.quote;
  // Pins saved earlier stay in the list, so unchecking one and saving removes it.
  const [pins] = useState(() => [...found, ...saved.filter(s => !found.some(p => key(p) === key(s)))]);
  const [checked, setChecked] = useState(() => new Set(pins.filter(p => saved.some(s => key(s) === key(p)) || (p.origin === 'selection' && found.includes(p)))));
  function save() {
    onSave(pins[0]!.path, selected).then(() => { toast.success(`핀 ${selected.length}건을 저장했습니다.`); onClose(); },
      (error: Error) => toast.error(`핀을 저장하지 못했습니다: ${error.message}`));
  }
  const selected = pins.filter(p => checked.has(p));
  function download() {
    const json = JSON.stringify({ schema: 'safe-room.key-tagger.passages.v1', passages: selected }, null, 2);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'safe-room-passages.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <Modal title="Key-tagger용 구절 준비" onClose={onClose} className="sr-pin-dialog">
    <p>{pins[0].path} · {labels[pins[0].category as Category]}</p>
    <p>선택한 문구와 함께 가져갈 태그 구절을 고르세요. JSON에 원문과 출처가 포함됩니다.</p>
    {pins.some(p => p.origin === 'tag') && <button type="button" onClick={() => setChecked(new Set(pins))}>
      태그 구절 모두 선택</button>}
    {pins.map(p => <label key={key(p)}>
      <input type="checkbox" checked={checked.has(p)} onChange={e => {
        const next = new Set(checked);
        if (e.target.checked) next.add(p); else next.delete(p);
        setChecked(next);
      }}/>
      <span><strong>{p.line}행 · {p.origin === 'selection' ? '선택 문구' : '태그 구절'}</strong>
      <small>{p.tags.map(t => '#' + t).join(' ')}</small>{p.quote}</span>
    </label>)}
    <div className="sr-modal-actions"><button onClick={save}>{selected.length}건 핀 저장</button><button disabled={!selected.length} onClick={download}>
      {selected.length}건 JSON 다운로드</button></div>
  </Modal>;
}
