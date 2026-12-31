import { sortBy } from "./canonical.ts";
import { classifyGeneric, isSourceFile } from "./classify.ts";
import {
  CONTRACT_VERSION,
  type AffectedTest,
  type ChangedFile,
  type FileRole,
  type ImpactReport,
  type ImpactRequest,
  type ImpactedOperation,
  type Unresolved,
} from "./contract.ts";
import { diffNameStatus, resolveCommit, type RawChange } from "./git.ts";

export const ENGINE_VERSION = "0.1.0";

export interface AdapterContext {
  repo: string;
  base: string;
  head: string;
  changes: readonly RawChange[];
}

export interface AdapterResult {
  /** 어댑터가 판정한 파일 역할. 일반 분류보다 우선한다. */
  roles: Record<string, FileRole>;
  operations: ImpactedOperation[];
  affectedTests: AffectedTest[];
  unresolved: Unresolved[];
}

/** 스택별 어댑터. 대상 저장소를 읽기만 해야 한다. */
export interface Adapter {
  name: string;
  version: string;
  /** base는 head에 없는 명세(전부 삭제)를 감지할 때 쓴다. */
  detect(repo: string, head: string, base?: string): boolean;
  analyze(ctx: AdapterContext): AdapterResult;
}

const opKey = (o: ImpactedOperation) => o.id;

function mergeOperations(ops: ImpactedOperation[]): ImpactedOperation[] {
  const byId = new Map<string, ImpactedOperation>();
  const rank = { removed: 0, added: 1, "signature-changed": 2, "behavior-may-change": 3 } as const;
  for (const op of ops) {
    const prev = byId.get(op.id);
    if (!prev) {
      byId.set(op.id, { ...op, evidence: [...op.evidence] });
      continue;
    }
    if (rank[op.change] < rank[prev.change]) prev.change = op.change;
    if (prev.nature === "unknown") prev.nature = op.nature;
    prev.evidence.push(...op.evidence);
  }
  return sortBy([...byId.values()], opKey).map((o) => {
    const seen = new Set<string>();
    const evidence = sortBy(o.evidence, (e) => `${e.kind}\0${e.path.join("\0")}`).filter((e) => {
      const k = `${e.kind}\0${e.path.join("\0")}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return { ...o, evidence };
  });
}

export function analyze(request: ImpactRequest, adapters: readonly Adapter[] = []): ImpactReport {
  const base = resolveCommit(request.repo, request.base);
  const head = resolveCommit(request.repo, request.head);
  const changes = diffNameStatus(request.repo, base, head);
  const ctx: AdapterContext = { repo: request.repo, base, head, changes };

  const active = sortBy(adapters.filter((a) => a.detect(request.repo, head, base)), (a) => a.name);
  const roles: Record<string, FileRole> = {};
  const operations: ImpactedOperation[] = [];
  const tests = new Map<string, AffectedTest>();
  const unresolved: Unresolved[] = [];

  for (const adapter of active) {
    const r = adapter.analyze(ctx);
    for (const [path, role] of Object.entries(r.roles)) if (role !== "unknown") roles[path] = role;
    for (const op of r.operations) {
      if (op.evidence.length === 0) throw new Error(`어댑터 ${adapter.name}가 근거 없는 연산을 냈다: ${op.id}`);
      operations.push(op);
    }
    for (const t of r.affectedTests) tests.set(`${t.path}\0${t.via}`, t);
    unresolved.push(...r.unresolved);
  }

  const changedFiles: ChangedFile[] = sortBy(changes, (c) => c.path).map((c) => {
    const role = roles[c.path] ?? classifyGeneric(c.path);
    return c.previousPath === undefined
      ? { path: c.path, status: c.status, role }
      : { path: c.path, previousPath: c.previousPath, status: c.status, role };
  });

  // 누락 0 규칙: 역할을 정하지 못한 파일은 모두 미해결로 보고한다.
  const reported = new Set(unresolved.map((u) => u.path));
  for (const f of changedFiles) {
    if (f.role !== "unknown" || reported.has(f.path)) continue;
    unresolved.push(
      isSourceFile(f.path) && active.length === 0
        ? { kind: "adapter-missing", path: f.path, detail: "소스 파일이지만 이 저장소를 해석할 어댑터가 없다" }
        : { kind: "unclassified-file", path: f.path, detail: "어떤 역할로도 분류하지 못했다" },
    );
  }

  const ops = mergeOperations(operations);
  const affectedTests = sortBy([...tests.values()], (t) => `${t.path}\0${t.via}`);
  const seenU = new Set<string>();
  const unresolvedSorted = sortBy(unresolved, (u) => `${u.path}\0${u.kind}\0${u.detail}`).filter((u) => {
    const k = `${u.path}\0${u.kind}\0${u.detail}`;
    if (seenU.has(k)) return false;
    seenU.add(k);
    return true;
  });

  const input: ImpactReport["input"] = { repo: request.repo, base, head };
  if (request.trigger) input.trigger = request.trigger;

  return {
    contractVersion: CONTRACT_VERSION,
    engine: { version: ENGINE_VERSION, adapters: active.map((a) => ({ name: a.name, version: a.version })) },
    input,
    changedFiles,
    operations: ops,
    affectedTests,
    unresolved: unresolvedSorted,
    summary: {
      changedFiles: changedFiles.length,
      operations: ops.length,
      added: ops.filter((o) => o.change === "added").length,
      removed: ops.filter((o) => o.change === "removed").length,
      changed: ops.filter((o) => o.change === "signature-changed" || o.change === "behavior-may-change").length,
      affectedTests: affectedTests.length,
      unresolved: unresolvedSorted.length,
    },
  };
}
