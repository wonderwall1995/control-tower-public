import type { Areas } from './product-areas.ts';

export type IssueSource = { script: string; index: number } | { alert: number } | { number: number; review: string; question: string };
export type IssuePreview = { title: string; body: string; board: string; digest: string; existing?: number };
export type IssueResult = { issue: number; linked: boolean; reused: boolean };

export type Notice = {
  alert?: number;
  packages?: { ecosystem: string; name: string; range: string | null; fix?: string }[];
  id: string;
  cve: string | null;
  title: string;
  date: string;
  level: string;
  url: string;
};
export type Feed = {
  name: string;
  updated: string | null;
  stale: boolean;
  nextRefresh?: string;
  notices: Notice[];
};
export type Check = {
  name: string;
  state: '확인' | '조치 필요' | '미확인';
  evidence: string;
};
export type SecurityJob = { name: string; app: number };
export type JobBindings = Partial<Record<'static' | 'dependency' | 'secrets', SecurityJob>>;
export type JobResult = { id: number; name: string; outcome: string; app?: number; provider?: string };
export type JobEvidence = { checks: JobResult[]; checksComplete: boolean };
/** One harness verification record. `match`: whether the files it checked are the files of the reviewed commit. */
export type LocalRecord = {
  folder: string;
  time: string;
  match: 'same' | 'head-only' | 'other' | 'unknown';
  security: 'passed' | 'failed' | 'incomplete' | 'none';
  audit: 'passed' | 'failed' | 'incomplete' | 'none';
};
export type LocalEvidence = { state: 'compared' | 'commit-missing' | 'no-checkout'; records: LocalRecord[] };
/** npm versions locked at one commit, and the ecosystems that have any manifest there. */
export type Inventory = {
  commit: string;
  complete: boolean;
  ecosystems: string[];
  known: string[];
  lockfile: string | null;
  areas: Areas;
  packages: Record<string, string[]>;
};
export type Requirement = {
  id: string;
  title: string;
  verdict: '충족' | '조치 필요' | '미확인';
  evidence: string;
  next: string;
  binding?: SecurityJob;
  runs?: number[];
};
export type Assessment = {
  version: string;
  commit?: string;
  time: string;
  items: Requirement[];
  local?: LocalEvidence;
};
export type Report = {
  inventory?: Inventory;
  assessment?: Assessment;
  previous?: Assessment;
  jobs?: JobResult[];
  repo: string;
  time: string;
  checks: Check[];
  alerts: Notice[];
  alertStatus: 'complete' | 'partial' | 'unavailable';
};

export type PullChoice = { number: number; title: string; state: string };
export type Verdict = '충족' | '조치 필요' | '미확인' | '해당 없음';
export type Revision = { base: string; head: string };
/** `start`: the commit the pull request's own change is compared with. `after`: the earlier pull request it is stacked on.
 *  `known`: false when GitHub did not say enough to rule out a stack. */
export type PullScope = { start: string; after: number | null; known: boolean };
export type PullPackages = { scope: PullScope; before: Inventory; now: Inventory };
export type ReviewRun = Revision & {
  scope?: PullScope;
  id: string;
  repo: string;
  number: number;
  time: string;
  checks: JobResult[];
  assessment?: Assessment;
  baseline?: Assessment;
  checksComplete: boolean;
  areas?: Areas;
  filesComplete: boolean;
  documents: string[];
  tests: string[];
};
export type Decision = { run: string; time: string; verdict: Verdict; note: string };
export type AiEvidence = { path: string; line: number; quote: string; check: '일치' | '줄 번호 다름' | '원문 없음' | '파일 없음' | '빈 인용';
  /** The quoted line was added or changed by this pull request. */
  added?: boolean };
/** `verdict`: what the model said. `final`: after its reading and quotes were checked; `problem` says why they differ. */
export type AiAnswer = { id: string; verdict: Verdict; final: Verdict; problem?: string; reason: string; searched: string; next: string; evidence: AiEvidence[] };
export type AiRun = {
  status: '완료' | '실패';
  problem?: string;
  model: string;
  seconds: number;
  cost: number | null;
  diffRead: number;
  filesRead?: number;
  calls: string[];
  answers: AiAnswer[];
  extra: { title: string; reason: string; evidence: AiEvidence[] }[];
};
/** What leaves this PC. `skipped`: changed files that are not sent; `masked`: passwords hidden in the copy. */
export type AiSent = { files: number; changed: number; skipped: string[]; masked: number; diffLines: number };
/** `origin`: for a problem, whether its quoted code came with this pull request or was there before. */
export type AiItem = { id: string; verdict: Verdict; why?: string; origin?: 'change' | 'existing' };
export type AiPreview = Revision & { scope?: PullScope; sent: AiSent; prompt: string };
export type AiReview = Revision & {
  kind: 'ai';
  repository?: boolean;
  id: string;
  time: string;
  questions: string;
  model: string;
  effort: string;
  /** Fingerprint of everything asked: the same value means the same code, change and questions. */
  prompt: string;
  scope?: PullScope;
  /** Claude Code version. */
  tool?: string;
  sent: AiSent;
  runs: AiRun[];
  items: AiItem[];
};
/** A person's verdict on one question of one AI review. The AI's own answer is never changed. */
export type Confirmation = { kind: 'confirm'; review: string; question: string; verdict: Verdict; note: string; time: string };
export type ReviewHistory = Revision & { runs: ReviewRun[]; decisions: Decision[]; ai: AiReview[]; confirmations: Confirmation[] };
