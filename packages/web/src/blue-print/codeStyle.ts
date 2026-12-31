import { useSyncExternalStore } from 'react';
import { CODE_GAPS, CODE_SIZE_MAX, CODE_SIZE_MIN } from '../../../shared/display.ts';

export type CodeStyle = { size: number; gap: number; font: string };
export const SIZE_MIN = CODE_SIZE_MIN, SIZE_MAX = CODE_SIZE_MAX, LINE_STEPS = CODE_GAPS;
/** The original gap between lines is 8px at 14px text; the steps keep a share of it. */
export const lineHeight = ({ size, gap }: { size: number; gap: number }) => size + Math.round((size * 8 / 14) * (gap / 100));
/** CSS font-family for the chosen font, falling back to the default when this PC lacks it. */
export const fontFamily = (font: string) => (font ? '"' + font + '", ' : '') + 'Consolas, monospace';

const fallback: CodeStyle = { size: 14, gap: 100, font: '' };
// The same characters the server's pattern (CODE_FONT_PATTERN) refuses.
const validFont = (font: unknown): font is string => typeof font === 'string' && font.length <= 100 && !['"', '\\', ';', '{', '}', '<', '>', '\n', '\r'].some((c) => font.includes(c));
/** A saved value merged over the defaults; anything missing or out of range keeps its default. */
export function readStyle(saved: { size?: unknown; gap?: unknown; font?: unknown } | null | undefined): CodeStyle {
  const { size, gap, font } = saved ?? {};
  return {
    size: typeof size === 'number' && Number.isInteger(size) && size >= SIZE_MIN && size <= SIZE_MAX ? size : fallback.size,
    gap: typeof gap === 'number' && LINE_STEPS.includes(gap) ? gap : fallback.gap,
    font: validFont(font) ? font : fallback.font,
  };
}

// One store for the code view and Settings, so a change shows at once. Kept in .local (the ui settings, like the
// sidebar width); localStorage is only a copy for the first paint.
const key = 'control-tower:bp:code';
function copy() {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<CodeStyle> | null; } catch { return null; }
}
let state = { style: readStyle(globalThis.localStorage ? copy() : null), error: '' };
const listeners = new Set<() => void>();
let loaded = false, changed = false, queue = Promise.resolve();
function publish(next: Partial<typeof state>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}
function apply(style: CodeStyle) {
  try { localStorage.setItem(key, JSON.stringify(style)); } catch { /* the .local copy still counts */ }
  publish({ style });
}
function save(patch: Partial<CodeStyle>) {
  const body = { codeSize: patch.size, codeGap: patch.gap, codeFont: patch.font };
  queue = queue.then(async () => {
    try {
      const response = await fetch('/api/settings/ui', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw Error(String(response.status));
      publish({ error: '' });
    } catch {
      publish({ error: '글자 설정을 .local에 저장하지 못했습니다.' });
    }
  });
}
export function setCodeStyle(patch: Partial<CodeStyle>) {
  if (patch.font !== undefined && !validFont(patch.font)) return publish({ error: '글꼴 이름에 쓸 수 없는 문자가 있습니다.' });
  changed = true;
  apply({ ...state.style, ...patch });
  save(patch);
}
function load() {
  if (loaded) return;
  loaded = true;
  fetch('/api/settings/ui').then((r) => (r.ok ? r.json() : null)).then((ui: { codeSize?: number; codeGap?: number; codeFont?: string } | null) => {
    // A choice made while loading wins.
    if (!ui || changed) return;
    if (ui.codeSize !== undefined || ui.codeGap !== undefined || ui.codeFont !== undefined)
      return apply(readStyle({ size: ui.codeSize, gap: ui.codeGap, font: ui.codeFont }));
    // Nothing in .local yet: move what this browser remembered.
    if (copy()) save(state.style);
  }).catch(() => { loaded = false; });
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  load();
  return () => { listeners.delete(listener); };
};
export function useCodeStyle() {
  const { style, error } = useSyncExternalStore(subscribe, () => state);
  return [style, setCodeStyle, error] as const;
}
