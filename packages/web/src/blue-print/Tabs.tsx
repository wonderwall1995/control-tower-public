import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type WheelEvent } from 'react';
import { Pin, X } from 'lucide-react';
import { moveTab } from './tabOrder';

type Props = {
  tabs: string[];
  pinned: string[];
  active: string;
  open: (path: string) => void;
  /** Closes these; `keep` is the file to show if the open one is among them. */
  close: (paths: string[], keep?: string) => void;
  reorder: (tabs: string[]) => void;
  togglePin: (path: string) => void;
};

/** The open files. Pinned ones stay at the left while the rest scroll; dragging reorders within a group, as in Chrome. */
export function Tabs({ tabs, pinned, active, open, close, reorder, togglePin }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const dragged = useRef('');
  const [menu, setMenu] = useState<{ path: string; x: number; y: number }>();
  const list = useRef<HTMLDivElement>(null);
  const held = tabs.filter((path) => pinned.includes(path));
  const loose = tabs.filter((path) => !pinned.includes(path));
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length, pinned.length]);
  // The menu closes on a press elsewhere, a resize, or leaving the window.
  useEffect(() => {
    if (!menu) return;
    list.current?.querySelector('button')?.focus();
    const dismiss = (event: Event) => { if (!list.current?.contains(event.target as Node)) setMenu(undefined); };
    const away = () => setMenu(undefined);
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', away);
    window.addEventListener('blur', away);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', away);
      window.removeEventListener('blur', away);
    };
  }, [menu]);
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') return setMenu(undefined);
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  }
  const item = (label: string, run: () => void, disabled = false) => (
    <button key={label} role="menuitem" disabled={disabled} onClick={() => { setMenu(undefined); run(); }}>{label}</button>
  );
  // The scrollbar is hidden (it pushed the tabs up), so the wheel scrolls sideways.
  const wheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY;
  };
  function over(event: DragEvent<HTMLDivElement>, path: string) {
    const from = dragged.current;
    if (!from || from === path || pinned.includes(from) !== pinned.includes(path)) return;
    event.preventDefault();
    // Move once the pointer passes the middle of the other tab, so the two do not swap back and forth.
    const box = event.currentTarget.getBoundingClientRect(), past = event.clientX > box.left + box.width / 2;
    if (tabs.indexOf(from) < tabs.indexOf(path) ? past : !past) reorder(moveTab(tabs, from, path));
  }
  const tab = (path: string) => (
    <div className="bp-tab" key={path} data-selected={active === path} data-pinned={pinned.includes(path) || undefined}
      draggable
      onContextMenu={(event) => {
        event.preventDefault();
        // Kept inside the window at its right edge.
        setMenu({ path, x: Math.min(event.clientX, window.innerWidth - 170), y: event.clientY });
      }}
      onDragStart={(event) => { dragged.current = path; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', path); }}
      onDragOver={(event) => over(event, path)}
      onDrop={(event) => event.preventDefault()}
      onDragEnd={() => { dragged.current = ''; }}>
      <button className="bp-pin" aria-pressed={pinned.includes(path)} aria-label={path + (pinned.includes(path) ? ' 고정 해제' : ' 고정')}
        title={pinned.includes(path) ? '고정 해제' : '왼쪽에 고정'} onClick={() => togglePin(path)}>
        <Pin />
      </button>
      <button role="tab" aria-selected={active === path} title={path} onClick={() => open(path)}
        onAuxClick={(event) => { if (event.button === 1) close([path]); }}>
        {path.split('/').at(-1)}
      </button>
      <button className="bp-tab-close" aria-label={path + ' 탭 닫기'} title="탭 닫기" onClick={() => close([path])}>
        <X />
      </button>
    </div>
  );
  // Closing several leaves pinned files open.
  const others = loose.filter((path) => path !== menu?.path);
  return (
    <>
      <div className="bp-strip" ref={strip} role="tablist" aria-label="열린 파일">
        {held.length > 0 && <div className="bp-tabs bp-tabs-pinned" onWheel={wheel}>{held.map(tab)}</div>}
        <div className="bp-tabs" onWheel={wheel}>{loose.map(tab)}</div>
      </div>
      {menu && (
        <div ref={list} className="bp-tab-menu" role="menu" aria-label={menu.path + ' 탭 메뉴'} data-ui-id="blue-print.source.tab-menu"
          style={{ left: menu.x, top: menu.y }} onKeyDown={keys} onContextMenu={(event) => event.preventDefault()}>
          {item('닫기', () => close([menu.path]))}
          {item('현재 탭 제외 닫기', () => close(others, menu.path), !others.length)}
          {item('모두 닫기', () => close(loose), !loose.length)}
          {item(pinned.includes(menu.path) ? '고정 해제' : '고정', () => togglePin(menu.path))}
        </div>
      )}
    </>
  );
}
