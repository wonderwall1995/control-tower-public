import type { RunKind } from '../run-outcome.ts';
// API Factory work recorded as runs (REQ-0023): change signals received and queue runs. A failed analysis is reported from api.ts.
export const runKind: RunKind = (method, route) => {
  if (method !== 'POST') return null;
  if (/^\/queue\/[0-9a-f]{24}\/run$/.test(route) || route === '/pulls/run') return '대기열 실행';
  return route === '/events' ? '변경 신호 수신' : null;
};
