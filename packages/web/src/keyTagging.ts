// Key 노트 창(KT 소유)을 다른 화면에서 열어 달라는 신호. 지금 화면에 그대로 띄운다(REQ-0100).
// Safe-room에서 최근에 연 문서 경로(최신 먼저). Safe-room이 쓰고 KT Key 노트 창이 읽는다(REQ-0100).
export const SAFE_ROOM_RECENT = 'safe-room.recent';
export const OPEN_KEY_TAGGING = 'ct:open-key-tagging';

// TC 화면의 `맥락 관리`(REQ-0084). 창은 KT 것이고 TC는 낱말 목록과 셀 고치기만 넘긴다.
export const OPEN_CONTEXT = 'ct:open-context';
export type ContextTc = { suite: string; source: number; id: string; words: string[] };
export type ContextRequest = {
  load: () => Promise<{ suites: string[]; tcs: ContextTc[] }>;
  accept: (tcs: ContextTc[], from: string, to: string) => Promise<void>;
};
