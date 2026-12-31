import type { RunKind } from '../run-outcome.ts';
// Safe-room work recorded as runs (REQ-0023): saving a note and the Git sync steps.
const MEMO_WORK = { '/reason': '연결 이유', '/rename': '메모 이름 바꾸기', '/delete': '메모 삭제' } as const;
export const runKind: RunKind = (method, route) => {
  if (method === 'PUT' && route === '/note') return '메모 저장';
  if (method === 'POST' && route in MEMO_WORK) return MEMO_WORK[route as keyof typeof MEMO_WORK];
  const sync = method === 'POST' ? /^\/sync\/(pull|push|commit)$/.exec(route) : null;
  return sync ? { pull: '당겨오기', push: '푸시', commit: '커밋' }[sync[1] as 'pull' | 'push' | 'commit'] : null;
};
