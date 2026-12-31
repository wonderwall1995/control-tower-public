// 기록 조회·판정. 원본 설명: docs/design/records-db.md 6절 (D4·D8)
// 판정(고정·버그·사용 중지·대체, 제안 수락·거절)은 사용자의 명령으로만 한다. 공장은 여기서 아무것도 스스로 정하지 않는다.
import {
  isTerminal,
  RecordError,
  RecordStore,
  type CaseRecord,
  type CaseStatus,
  type Execution,
  type Proposal,
  type Run,
  type StatusEvent,
  type Target,
} from "../records/index.ts";

/** 기존 기록 DB만 연다. 조회·판정은 대상을 새로 등록하지 않는다. */
export function withExistingStore<T>(db: string, targetId: string | undefined, fn: (s: RecordStore) => T): T {
  const store = RecordStore.open(db);
  try {
    if (targetId !== undefined && !store.getTarget(targetId)) throw new RecordError(`대상이 없다: ${targetId}`);
    return fn(store);
  } finally {
    store.close();
  }
}

const STATUSES: readonly CaseStatus[] = ["generated", "passed", "pending-review", "pinned", "bug", "retired", "superseded"];

export function parseStatus(s: string): CaseStatus {
  if (!(STATUSES as readonly string[]).includes(s)) throw new RecordError(`알 수 없는 상태: ${s} (${STATUSES.join("|")})`);
  return s as CaseStatus;
}

/** 케이스 id 또는 6자 이상의 고유한 앞부분. */
export function resolveCase(store: RecordStore, ref: string, targetId?: string): CaseRecord {
  const exact = store.getCase(ref);
  if (exact && (targetId === undefined || exact.targetId === targetId)) return exact;
  if (ref.length < 6) throw new RecordError(`케이스 id는 6자 이상 써야 한다: ${ref}`);
  const hits = store.listCases(targetId === undefined ? {} : { targetId }).filter((c) => c.id.startsWith(ref));
  if (hits.length === 1) return hits[0]!;
  throw new RecordError(hits.length ? `케이스 id가 여럿과 맞는다: ${ref}` : `케이스가 없다: ${ref}`);
}

export interface RunLine {
  run: Run;
  generated: number;
  results: Record<"pass" | "fail" | "error", number>;
}

export interface StatusView {
  target: Target;
  cases: Partial<Record<CaseStatus, number>>;
  openProposals: number;
  runs: RunLine[];
}

function runLine(store: RecordStore, run: Run): RunLine {
  const s = store.runSummary(run.id);
  const results = { pass: 0, fail: 0, error: 0 };
  for (const e of s.executions) results[e.result]++;
  return { run, generated: s.generated.length, results };
}

export function statusView(store: RecordStore, targetId: string, recentRuns = 5): StatusView {
  const cases: Partial<Record<CaseStatus, number>> = {};
  for (const c of store.listCases({ targetId })) cases[c.status] = (cases[c.status] ?? 0) + 1;
  const runs = store.listRuns(targetId).slice(-recentRuns).reverse();
  return {
    target: store.getTarget(targetId)!,
    cases,
    openProposals: store.listProposals({ targetId, state: "open" }).length,
    runs: runs.map((r) => runLine(store, r)),
  };
}

export function runsView(store: RecordStore, targetId: string): RunLine[] {
  return store.listRuns(targetId).reverse().map((r) => runLine(store, r));
}

export interface ProposalView extends Proposal {
  case: CaseRecord;
  replacement?: CaseRecord;
  /** 대체 케이스가 지금도 유효하다(끝 상태가 아니고, 그 자신을 대체하자는 열린 제안이 없다). */
  current?: boolean;
}

function isCurrent(store: RecordStore, c: CaseRecord): boolean {
  return !isTerminal(c.status) && !store.listProposals({ caseId: c.id, state: "open" }).some((p) => p.kind === "supersede");
}

export function proposalsView(store: RecordStore, targetId: string, state?: Proposal["state"]): ProposalView[] {
  return store.listProposals({ targetId, ...(state ? { state } : {}) }).map((p) => {
    const v: ProposalView = { ...p, case: store.getCase(p.caseId)! };
    if (p.replacementCaseId !== undefined) {
      const r = store.getCase(p.replacementCaseId)!;
      v.replacement = r;
      v.current = isCurrent(store, r);
    }
    return v;
  });
}

export interface CaseView {
  case: CaseRecord;
  history: StatusEvent[];
  executions: Execution[];
  proposals: Proposal[];
}

export function caseView(store: RecordStore, ref: string, targetId?: string): CaseView {
  const c = resolveCase(store, ref, targetId);
  return { case: c, history: store.history(c.id), executions: store.listExecutions({ caseId: c.id }), proposals: store.listProposals({ caseId: c.id }) };
}

export interface Decision {
  seq: number;
  caseId: string;
  outcome: "accepted" | "rejected" | "skipped";
  status?: CaseStatus;
  note?: string;
}

function checkTarget(store: RecordStore, seq: number, targetId: string): Proposal {
  const p = store.getProposal(seq);
  if (!p || store.getCase(p.caseId)?.targetId !== targetId) throw new RecordError(`이 대상의 제안이 아니다: ${seq}`);
  return p;
}

/**
 * 사용자가 고른 제안을 수락한다. `current`면 대체 케이스가 지금도 유효한 열린 대체 제안 전부를 고른 것으로 본다.
 * 앞의 수락으로 이미 닫힌 제안은 건너뛴다.
 */
export function acceptProposals(store: RecordStore, targetId: string, sel: { seqs: number[]; current?: boolean }, reason: string): Decision[] {
  const seqs = [...sel.seqs];
  if (sel.current) {
    for (const p of proposalsView(store, targetId, "open")) if (p.kind === "supersede" && p.current && !seqs.includes(p.seq)) seqs.push(p.seq);
  }
  if (!seqs.length) throw new RecordError("수락할 제안이 없다");
  for (const s of seqs) checkTarget(store, s, targetId);
  return seqs.map((seq) => {
    const p = store.getProposal(seq)!;
    if (p.state !== "open") return { seq, caseId: p.caseId, outcome: "skipped", note: `이미 ${p.state}` };
    return { seq, caseId: p.caseId, outcome: "accepted", status: store.acceptProposal(seq, reason) };
  });
}

export function rejectProposals(store: RecordStore, targetId: string, seqs: number[], reason: string): Decision[] {
  if (!seqs.length) throw new RecordError("거절할 제안이 없다");
  for (const s of seqs) checkTarget(store, s, targetId);
  return seqs.map((seq) => {
    const p = store.getProposal(seq)!;
    if (p.state !== "open") return { seq, caseId: p.caseId, outcome: "skipped", note: `이미 ${p.state}` };
    store.rejectProposal(seq, reason);
    return { seq, caseId: p.caseId, outcome: "rejected" };
  });
}

const JUDGE: readonly CaseStatus[] = ["pinned", "bug", "retired"];

/** 사용자 판정: 판정 대기 → 고정·버그, 아무 상태 → 사용 중지. 대체는 제안 수락이나 replacement로 한다. */
export function judgeCase(store: RecordStore, targetId: string, ref: string, to: CaseStatus, reason: string, replacementRef?: string): CaseRecord {
  const c = resolveCase(store, ref, targetId);
  if (to === "superseded") {
    if (replacementRef === undefined) throw new RecordError("대체됨에는 --replacement가 필요하다");
    const r = resolveCase(store, replacementRef, targetId);
    store.transition(c.id, to, { actor: "user", reason, replacementCaseId: r.id });
  } else {
    if (!JUDGE.includes(to)) throw new RecordError(`판정할 수 있는 상태: ${[...JUDGE, "superseded"].join("|")}`);
    if (replacementRef !== undefined) throw new RecordError("--replacement는 superseded에만 쓴다");
    store.transition(c.id, to, { actor: "user", reason });
  }
  return store.getCase(c.id)!;
}
