export type Workbench = { id: string; repo: string; branch: string; commit: string; files: string[]; copy?: boolean; history?: { branch: string; commit: string }[] };
export const copyLabel = (space: Workbench) => space.copy ? ` · 복제본 ${space.id.slice(0, 6)}` : '';
export type FileRef = { space: Workbench; path: string };
export const isDoc = (path: string) => path.startsWith('docs/') && path.endsWith('.md');
export type Review = { definition: string; body: string; related: string };
export type ReviewData = {
  record: { bp?: Review; safeRoom?: Review };
  revision: string | null;
  linked: { path: string; review: Review; author: 'bp' | 'safeRoom' }[];
};
export async function workbench<T>(action: string, body: unknown): Promise<T> {
  const res = await fetch('/api/workbench/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => null);
    throw new Error(error?.error || '작업대를 열 수 없습니다.');
  }
  return res.json();
}
export const ref = (file: FileRef) => ({ id: file.space.id, commit: file.space.commit, path: file.path });
export function sourceLink(file: FileRef, path: string) {
  const target = isDoc(path) ? '/safe-room' : '/blue-print';
  return target + '?' + new URLSearchParams({ ...ref(file), path, workbench: '1' });
}
export async function requestedFile(spaces: Workbench[]) {
  const params = new URLSearchParams(location.search);
  if (params.get('workbench') !== '1') return;
  const current = spaces.find((s) => s.id === params.get('id'));
  const commit = params.get('commit');
  if (!current || !commit) return;
  const space = current.commit === commit ? current :
    await workbench<Workbench>('snapshot', { id: current.id, commit });
  const path = params.get('path');
  if (space && path && space.files.includes(path)) return { space, path };
}
