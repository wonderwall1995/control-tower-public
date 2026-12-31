import type { RunKind } from '../run-outcome.ts';
// TC work recorded as runs (REQ-0023): writes, except reads that use POST (preview, view, classify).
// Import/manage/restore/init without `apply` are previews too; api.ts reports them as not recorded.
export const runKind: RunKind = (method, route) => {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  if (/\/(preview|view|classify)(\/|$)/.test(route) || route === '/session' || route === '/trace') return null;
  return `${method} ${route.replace(/\/[^/]*\d[^/]*(?=\/|$)/g, '/:id')}`;
};
