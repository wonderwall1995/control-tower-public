// Light/dark mode (REQ-0026). The choice lives in .local (central settings, section "ui"); the browser keeps a copy only so the
// first paint uses it before the server answers. It is applied as <html data-theme="light|dark">.
import { useEffect, useSyncExternalStore } from 'react';
import { toast } from './toast';

export type Theme = 'light' | 'dark';
const CACHE = 'control-tower:theme';
const listeners = new Set<() => void>();
let theme: Theme = globalThis.localStorage?.getItem(CACHE) === 'dark' ? 'dark' : 'light';
const apply = () => { document.documentElement.dataset.theme = theme; };
apply();

function set(next: Theme) {
  theme = next;
  try { localStorage.setItem(CACHE, next); } catch { /* the .local copy is the one that counts */ }
  apply();
  for (const listener of listeners) listener();
}
export const useTheme = () => useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => theme);

/** Saves to .local; on failure the page goes back to the saved choice. */
export async function chooseTheme(next: Theme) {
  const before = theme;
  set(next);
  try {
    const response = await fetch('/api/settings/ui', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: next }) });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `저장 실패 ${response.status}`);
  } catch (error) { set(before); toast.error(`화면 모드를 저장하지 못했습니다: ${(error as Error).message}`); }
}

/** One [W]/[D] button in the header, right of the Safe-room door: shows the current mode, a click switches to the other. Reads the saved choice once on mount. */
export function ThemeToggle() {
  const current = useTheme();
  useEffect(() => {
    fetch('/api/settings/ui').then(r => r.ok ? r.json() : null).then((saved: { theme?: Theme } | null) => { if (saved?.theme && saved.theme !== theme) set(saved.theme); }).catch(() => {});
  }, []);
  const dark = current === 'dark';
  return <button type="button" className="theme-toggle" onClick={() => void chooseTheme(dark ? 'light' : 'dark')}
    aria-label={dark ? '어두운 화면(Dark), 누르면 밝은 화면' : '밝은 화면(White), 누르면 어두운 화면'} title={dark ? '어두운 화면(Dark) → 밝은 화면으로' : '밝은 화면(White) → 어두운 화면으로'}
    data-ui-id="overview.header.theme" data-ui-info="밝은(W)·어두운(D) 화면 모드 전환 버튼 하나, 누를 때마다 바뀜, .local에 저장(REQ-0026)">{dark ? 'D' : 'W'}</button>;
}
