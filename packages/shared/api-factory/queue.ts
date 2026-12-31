// API Factory 대기열 계약. server·web이 함께 쓴다.
export const changeSources = ['github-app', 'hermes', 'manual'] as const;
export type ChangeSource = typeof changeSources[number];
/** queued: 받음 → running: 영향 분석 중 → ready: Claude Code 작업 명세 준비됨 | failed */
export type QueueStatus = 'queued' | 'running' | 'ready' | 'failed';

/** 입력 API가 받는 변경 신호. 원문 webhook 본문은 받지 않는다. */
export type ChangeInput = {
  source: ChangeSource; deliveryId: string; repository: string; ref: string;
  before: string; after: string; prNumber?: number; title?: string; author?: string;
  /** 실행에 넣은 PR과 그때의 head·대상 브랜치. */
  members?: { number: number; head: string; base?: string }[];
  /** 고르지 않았지만(Pass 등) 위 PR이 품고 있어 변경에 들어간 PR. */
  included?: number[];
};
/** QA 테스트 생성 결과(REQ-0054). 수치는 실제 실행한 테스트 기준이며 실행한 경우만 있다(assumed는 실행 전에는 소스 기준). */
export type TestResult = {
  files: number; ran: boolean; rounds: number; assumed: number; commit: string;
  /** 서버가 <API>/version으로 그 커밋을 확인해 준 경우만 true. */
  commitConfirmed: boolean;
  passed?: number; failed?: number;
  /** 추정에 기댄 실패. 결함이 아니라 확인 필요(DEC-0052). */
  check?: number;
  /** 검증 전제가 없어 건너뜀 / 로드 실패·시간 초과로 확인하지 못함. */
  skipped?: number; broken?: number;
  runError?: string; warnings?: string[];
  /** 허용한 시험용 API를 쓴 테스트 수(DEC-0054). 0보다 크면 실제 스케줄러는 미검증. */
  testApi?: number;
  /** 통과하지 않은 테스트(최대 200): 무엇이 왜. */
  issues?: { file: string; name: string; kind: 'failed' | 'check' | 'skipped' | 'broken'; reason: string }[];
};
export type TestsState = { state: 'writing' | 'running' | 'done' | 'failed'; message: string; updatedAt: string; result?: TestResult };
export type QueueItem = ChangeInput & {
  schemaVersion: 1; id: string; status: QueueStatus; receivedAt: string; updatedAt: string;
  tests?: TestsState;
  /** 완료를 작업 대기로 되돌린 횟수(재시작 표시). */
  restarts?: number;
  /** 실패 이유나 결과 요약 한 줄. */
  message?: string;
  /** 영향 분석 요약(ready일 때). */
  impact?: { operations: number; unresolved: number; reportSha256: string };
  /** ready지만 사람이 볼 것: 지도 기준 커밋 불일치, 대상 이름 충돌 등. */
  warnings?: string[];
};
export type FactoryPull = { number: number; title: string; author: string; base: string; updatedAt: string;
  /** 작업 브랜치 이름. 같은 저장소의 브랜치일 때만 있다(fork의 것은 다른 PR의 부모가 될 수 없다). */
  branch?: string };
/** 컨베이어 벨트에 막 올라온 열린 PR(아직 실행하지 않음). */
export type FactoryIncoming = FactoryPull & { repo: string; head: string;
  /** 쌓인 PR의 깊이: 1 = 다른 열린 PR 위가 아님. parent는 바로 아래 PR 번호. */
  depth: number; parent?: number; parentDraft?: boolean };
/** 사람이 벨트에서 표시한 것(.local marks.json). passed는 head가 같은 동안만 유효하다. */
export type FactoryMark = { repository: string; prNumber?: number; head: string; title: string; author: string; base: string; passed: boolean; restarts: number; updatedAt: string };
export type FactoryStatus = {
  /** GitHub 토큰이 설정됐는지(REQ-0053 수동 실행). 값은 보내지 않는다. */
  github?: boolean;
  ingest: boolean; targets: string[];
  /** targets.json에 있지만 로컬 경로가 없거나 Git 저장소가 아닌 대상. */
  missingTargets: string[];
  /** 형식이 틀린 targets.json 항목 이름. 파일 자체를 못 읽으면 ['targets.json']. */
  invalidTargets: string[];
  /** 읽지 못한 대기열 파일 이름(손대지 않고 건너뜀). */
  brokenItems: string[];
  recordsDb: boolean;
  counts: Record<QueueStatus, number>; lastReceivedAt: string | null;
};
