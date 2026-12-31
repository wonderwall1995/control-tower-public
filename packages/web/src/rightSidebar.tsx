// One right-sidebar width for every page (REQ-0024): dragging it in any tab changes it in all tabs, and it is remembered.
import { useSyncExternalStore, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import { RIGHT_DEFAULT, RIGHT_MAX, RIGHT_MIN } from './rightSidebarSize';
import { toast } from './toast';
export { RIGHT_DEFAULT, RIGHT_MAX, RIGHT_MIN };
const KEY = 'control-tower:right-sidebar-width';
const clamp = (value: number) => Math.round(Math.min(RIGHT_MAX, Math.max(RIGHT_MIN, value)));
const listeners = new Set<() => void>();
let width = (() => { const saved = Number(globalThis.localStorage?.getItem(KEY)); return Number.isFinite(saved) && saved > 0 ? clamp(saved) : RIGHT_DEFAULT; })();

// The width is kept in .local (Settings › Display, REQ-0027); localStorage is only a copy for the first paint.
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function apply(next: number) {
  width = next;
  try { localStorage.setItem(KEY, String(next)); } catch { /* storage full or blocked: the width still applies for this visit */ }
  for (const listener of listeners) listener();
}
/** Changes the width in every tab and saves it to .local shortly after the last change (a drag sends one request). */
export function setRightWidth(value: number) {
  const next = clamp(value);
  if (next === width) return;
  apply(next);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fetch('/api/settings/ui', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rightWidth: next }) })
      .then(r => { if (!r.ok) throw new Error(`${r.status}`); }).catch(error => toast.error(`오른쪽 사이드바 너비를 저장하지 못했습니다: ${(error as Error).message}`));
  }, 400);
}
let loaded = false;
export function useRightWidth(): number {
  if (!loaded) {
    loaded = true;
    fetch('/api/settings/ui').then(r => r.ok ? r.json() : null).then((s: { rightWidth?: number | null } | null) => { if (s?.rightWidth) apply(clamp(s.rightWidth)); }).catch(() => {});
  }
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => width);
}

/** The drag handle on a right sidebar's left edge. Double-click resets; arrow keys step by 10px. */
export function RightResizer({ id }: { id: string }) {
  const current = useRightWidth();
  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX, start = current, target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => setRightWidth(start - (e.clientX - startX));
    const up = () => { target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };
  const key = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowLeft' ? 10 : event.key === 'ArrowRight' ? -10 : 0;
    if (step) { event.preventDefault(); setRightWidth(current + step); }
  };
  return <div className="ct-right-resizer" role="separator" aria-orientation="vertical" aria-label="오른쪽 사이드바 너비" aria-valuemin={RIGHT_MIN} aria-valuemax={RIGHT_MAX} aria-valuenow={current}
    tabIndex={0} onPointerDown={down} onKeyDown={key} onDoubleClick={() => setRightWidth(RIGHT_DEFAULT)} data-ui-id={id} data-ui-info="오른쪽 사이드바 너비 조절(모든 탭 공통, 더블클릭 기본값)"/>;
}
