// 맥락 기능(REQ-0084)이 생긴 날. 이보다 먼저 만든 Key 노트는 TC 화면에서 `(정체불명)`으로 묶는다.
export const CONTEXT_SINCE = '2026-12-30T00:00:00.000Z'
export const isUnknownNote = (note: { createdAt: string }) => note.createdAt < CONTEXT_SINCE
