// Which features skip their Help page (REQ-0098). Kept in .local with the other display settings; the browser only mirrors it.
import { useSyncExternalStore } from 'react';
import type { HelpFeature } from '@control-tower/shared/help.ts';
import { toast } from '../toast';

const listeners = new Set<() => void>();
let hidden: readonly HelpFeature[] = [];
let loaded = false;
function set(next: readonly HelpFeature[]) {
  hidden = next;
  for (const listener of listeners) listener();
}

export function useHiddenHelp(): readonly HelpFeature[] {
  if (!loaded) {
    loaded = true;
    fetch('/api/settings/ui').then(r => r.ok ? r.json() : null).then((saved: { helpHidden?: HelpFeature[] } | null) => { if (saved?.helpHidden) set(saved.helpHidden); }).catch(() => {});
  }
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => hidden);
}

export async function setHelpHidden(feature: HelpFeature, hide: boolean) {
  const before = hidden;
  const next = [...before.filter(id => id !== feature), ...(hide ? [feature] : [])];
  set(next);
  try {
    const response = await fetch('/api/settings/ui', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ helpHidden: next }) });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `저장 실패 ${response.status}`);
  } catch (error) { set(before); toast.error(`Help 설정을 저장하지 못했습니다: ${(error as Error).message}`); }
}
