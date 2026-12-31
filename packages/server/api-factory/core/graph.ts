// 스택과 무관한 코어 그래프 모델. 원본 설명: docs/design/impact-engine-contract.md 5절.
// 어댑터는 한 시점(커밋)의 그래프만 만든다. 영향 전파·근거 경로·연산 비교는 여기서 한다.
import { sortBy } from "./canonical.ts";
import type {
  AffectedTest,
  Evidence,
  FileRole,
  ImpactedOperation,
  OperationId,
  OperationNature,
  Unresolved,
} from "./contract.ts";
import type { Adapter, AdapterContext, AdapterResult } from "./engine.ts";
import { gitRepoView, type RawChange, type RepoView } from "./git.ts";

export type NodeKind = "operation" | "definition" | "file" | "data-model" | "external" | "test" | "harness";
export type EdgeKind =
  | "defines" // definition → operation
  | "imports" // file → file
  | "reads" // file → data-model
  | "writes" // file → data-model
  | "calls-external" // file → external
  | "exercises" // test → operation
  | "test-imports" // test → file | harness
  | "harness-uses"; // harness → file

export interface GraphNode {
  /** 그래프 안에서 유일한 식별자. 만들 때는 nodeId 도우미를 쓴다. */
  id: string;
  kind: NodeKind;
  /** 파일에 묶인 노드(file·definition·test·harness)의 저장소 상대 경로. */
  path?: string;
  /** operation: 외부에서 보이는 서명(인자·반환 타입 등). base·head 비교에 쓴다. */
  signature?: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: EdgeKind;
}

const EDGE_RULES: Record<EdgeKind, { from: readonly NodeKind[]; to: readonly NodeKind[] }> = {
  defines: { from: ["definition"], to: ["operation"] },
  imports: { from: ["file"], to: ["file"] },
  reads: { from: ["file"], to: ["data-model"] },
  writes: { from: ["file"], to: ["data-model"] },
  "calls-external": { from: ["file"], to: ["external"] },
  exercises: { from: ["test"], to: ["operation"] },
  "test-imports": { from: ["test"], to: ["file", "harness"] },
  "harness-uses": { from: ["harness"], to: ["file"] },
};

const PATH_KINDS: readonly NodeKind[] = ["file", "definition", "test", "harness"];

export const nodeId = {
  operation: (id: OperationId) => `operation:${id}`,
  definition: (path: string, name: string) => `definition:${path}#${name}`,
  file: (path: string) => `file:${path}`,
  dataModel: (name: string) => `data-model:${name}`,
  external: (name: string) => `external:${name}`,
  test: (path: string) => `test:${path}`,
  harness: (path: string) => `harness:${path}`,
};

/** 변경 불가능한 한 시점의 그래프. 노드·간선은 정렬돼 있다. */
export class Graph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  private readonly byId: Map<string, GraphNode>;
  private readonly out: Map<string, GraphEdge[]>;
  private readonly inc: Map<string, GraphEdge[]>;
  private readonly byPath: Map<string, GraphNode[]>;

  constructor(nodes: readonly GraphNode[], edges: readonly GraphEdge[]) {
    this.nodes = sortBy(nodes, (n) => n.id);
    this.edges = sortBy(edges, edgeKey);
    this.byId = new Map(this.nodes.map((n) => [n.id, n]));
    this.out = new Map();
    this.inc = new Map();
    this.byPath = new Map();
    for (const e of this.edges) {
      push(this.out, e.from, e);
      push(this.inc, e.to, e);
    }
    for (const n of this.nodes) if (n.path !== undefined) push(this.byPath, n.path, n);
  }

  node(id: string): GraphNode | undefined {
    return this.byId.get(id);
  }
  outgoing(id: string, kind?: EdgeKind): GraphEdge[] {
    const list = this.out.get(id) ?? [];
    return kind ? list.filter((e) => e.kind === kind) : list;
  }
  incoming(id: string, kind?: EdgeKind): GraphEdge[] {
    const list = this.inc.get(id) ?? [];
    return kind ? list.filter((e) => e.kind === kind) : list;
  }
  atPath(path: string): GraphNode[] {
    return this.byPath.get(path) ?? [];
  }
  operations(): GraphNode[] {
    return this.nodes.filter((n) => n.kind === "operation");
  }
  /** 결정적 직렬화용. */
  toJSON(): { nodes: GraphNode[]; edges: GraphEdge[] } {
    return { nodes: [...this.nodes], edges: [...this.edges] };
  }
}

const edgeKey = (e: GraphEdge) => `${e.from}\0${e.kind}\0${e.to}`;

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** 어댑터가 그래프를 쌓는 도구. 종류가 맞지 않는 간선이나 같은 id의 다른 노드는 즉시 거부한다. */
export class GraphBuilder {
  private readonly nodes = new Map<string, GraphNode>();
  private readonly edges = new Map<string, GraphEdge>();

  node(n: GraphNode): this {
    if (PATH_KINDS.includes(n.kind) !== (n.path !== undefined)) {
      throw new Error(`노드 ${n.id}: ${n.kind}에는 path가 ${PATH_KINDS.includes(n.kind) ? "필요하다" : "없어야 한다"}`);
    }
    if (n.signature !== undefined && n.kind !== "operation") throw new Error(`노드 ${n.id}: signature는 operation에만 둔다`);
    const prev = this.nodes.get(n.id);
    if (prev && (prev.kind !== n.kind || prev.path !== n.path || prev.signature !== n.signature)) {
      throw new Error(`노드 ${n.id}가 서로 다른 내용으로 두 번 추가됐다`);
    }
    this.nodes.set(n.id, { ...n });
    return this;
  }

  edge(from: string, kind: EdgeKind, to: string): this {
    this.edges.set(edgeKey({ from, to, kind }), { from, to, kind });
    return this;
  }

  build(): Graph {
    for (const e of this.edges.values()) {
      const a = this.nodes.get(e.from);
      const b = this.nodes.get(e.to);
      if (!a || !b) throw new Error(`간선 ${e.from} -${e.kind}-> ${e.to}: 없는 노드를 가리킨다`);
      const rule = EDGE_RULES[e.kind];
      if (!rule.from.includes(a.kind) || !rule.to.includes(b.kind)) {
        throw new Error(`간선 ${e.kind}는 ${a.kind} → ${b.kind}를 잇지 못한다`);
      }
    }
    return new Graph([...this.nodes.values()], [...this.edges.values()]);
  }
}

export interface OperationDiff {
  added: OperationId[];
  removed: OperationId[];
  /** 양쪽에 있고 서명이 다른 연산. */
  changed: OperationId[];
}

const opIdOf = (n: GraphNode) => n.id.slice("operation:".length);

/** 두 시점의 연산 집합과 서명을 비교한다. */
export function diffOperations(before: Graph, after: Graph): OperationDiff {
  const b = new Map(before.operations().map((n) => [opIdOf(n), n.signature]));
  const a = new Map(after.operations().map((n) => [opIdOf(n), n.signature]));
  const added = [...a.keys()].filter((id) => !b.has(id));
  const removed = [...b.keys()].filter((id) => !a.has(id));
  const changed = [...a.keys()].filter((id) => b.has(id) && b.get(id) !== a.get(id));
  const s = (xs: string[]) => sortBy(xs, (x) => x);
  return { added: s(added), removed: s(removed), changed: s(changed) };
}

export interface PropagationOptions {
  /** 변경 파일에서 연산 정의 파일까지 따라갈 역 import 최대 단계. 계약 7절의 열린 질문, 검증 결과로 정한다. */
  maxImportDepth?: number;
}

export const DEFAULT_MAX_IMPORT_DEPTH = 2;

export interface Propagation {
  roles: Record<string, FileRole>;
  operations: ImpactedOperation[];
  affectedTests: AffectedTest[];
  unresolved: Unresolved[];
}

/**
 * 한 시점의 그래프에서 변경 경로들의 영향을 전파한다.
 * base 그래프에는 삭제·변경 전 경로를, head 그래프에는 추가·변경 후 경로를 넣어 두 번 부른다.
 */
export function propagate(graph: Graph, changedPaths: readonly string[], options: PropagationOptions = {}): Propagation {
  const maxDepth = options.maxImportDepth ?? DEFAULT_MAX_IMPORT_DEPTH;
  const changed = sortBy([...new Set(changedPaths)], (p) => p);
  const roles: Record<string, FileRole> = {};
  const ops = new Map<OperationId, ImpactedOperation>();
  const tests = new Map<string, AffectedTest>();
  const unresolved: Unresolved[] = [];

  const defsByPath = new Map<string, GraphNode[]>();
  for (const n of graph.nodes) if (n.kind === "definition") push(defsByPath, n.path as string, n);

  const addOp = (id: OperationId, evidence: Evidence) => {
    const prev = ops.get(id);
    if (prev) prev.evidence.push(evidence);
    else ops.set(id, { id, change: "behavior-may-change", nature: natureOf(graph, id, maxDepth), evidence: [evidence] });
  };
  const opsDefinedIn = (path: string): OperationId[] =>
    (defsByPath.get(path) ?? []).flatMap((d) => graph.outgoing(d.id, "defines").map((e) => e.to.slice("operation:".length)));

  /** 변경 경로마다 역 import를 너비 우선으로 따라간 최단 경로. 이웃은 정렬돼 있어 결과가 결정적이다. */
  const reached = new Map<string, string[]>(); // 파일 경로 → 그 파일까지의 경로(변경 파일부터)
  for (const start of changed) {
    const isFile = graph.node(nodeId.file(start)) !== undefined || defsByPath.has(start);
    for (const n of graph.atPath(start)) {
      if (n.kind === "test") roles[start] = "test";
      if (n.kind === "harness") roles[start] = "test-harness";
    }
    if (!isFile) continue;

    const seen = new Map<string, string[]>([[start, [start]]]);
    let frontier = [start];
    for (let depth = 0; depth <= maxDepth && frontier.length > 0; depth++) {
      const next: string[] = [];
      for (const path of frontier) {
        const trail = seen.get(path) as string[];
        if (!reached.has(path) || (reached.get(path) as string[]).length > trail.length) reached.set(path, trail);
        for (const opId of opsDefinedIn(path)) {
          addOp(opId, { kind: depth === 0 ? "definition-changed" : "reaches-changed-file", path: [...trail, opId] });
        }
        if (depth === maxDepth) continue;
        for (const e of graph.incoming(nodeId.file(path), "imports")) {
          const importer = graph.node(e.from)?.path as string;
          if (seen.has(importer)) continue;
          seen.set(importer, [...trail, importer]);
          next.push(importer);
        }
      }
      frontier = sortBy(next, (p) => p);
    }

    const definesHere = opsDefinedIn(start).length > 0;
    const reachesOp = [...seen.keys()].some((p) => opsDefinedIn(p).length > 0);
    if (definesHere) roles[start] = "operation-definition";
    else if (reachesOp) roles[start] ??= "reachable-source";
    else if (roles[start] === undefined) {
      unresolved.push({
        kind: "unclassified-file",
        path: start,
        detail: `그래프에 있는 소스지만 역 import ${maxDepth}단계 안에서 어떤 연산 정의에도 닿지 않는다`,
      });
    }
  }

  // 테스트: 간선 세 종류(분석 11.3 검수 3).
  const impacted = new Set(ops.keys());
  const changedSet = new Set(changed);
  const changedHarness = new Set<string>();
  for (const n of graph.nodes) {
    if (n.kind !== "harness") continue;
    const uses = graph.outgoing(n.id, "harness-uses").some((e) => reached.has(graph.node(e.to)?.path as string));
    if (changedSet.has(n.path as string) || uses) changedHarness.add(n.id);
  }
  for (const n of graph.nodes) {
    if (n.kind !== "test") continue;
    const path = n.path as string;
    if (graph.outgoing(n.id, "exercises").some((e) => impacted.has(e.to.slice("operation:".length)))) {
      tests.set(`${path}\0operation`, { path, via: "operation" });
    }
    for (const e of graph.outgoing(n.id, "test-imports")) {
      const target = graph.node(e.to) as GraphNode;
      if (target.kind === "file" && reached.has(target.path as string)) tests.set(`${path}\0direct-import`, { path, via: "direct-import" });
      if (target.kind === "harness" && changedHarness.has(target.id)) tests.set(`${path}\0harness`, { path, via: "harness" });
    }
  }

  return {
    roles,
    operations: sortBy([...ops.values()], (o) => o.id),
    affectedTests: sortBy([...tests.values()], (t) => `${t.path}\0${t.via}`),
    unresolved,
  };
}

/**
 * 연산의 성격(계층 판정 입력). 정의 파일에서 import를 maxDepth까지 따라가 데이터 접근을 찾는다.
 * 쓰기 > 외부 호출 > 읽기 순으로 정한다. 아무것도 못 찾으면 "pure"라고 단정하지 않고 "unknown"으로 둔다.
 */
function natureOf(graph: Graph, opId: OperationId, maxDepth: number): OperationNature {
  const files = new Set<string>();
  let frontier = graph
    .incoming(nodeId.operation(opId), "defines")
    .map((e) => graph.node(e.from)?.path as string);
  for (let depth = 0; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const p of frontier) {
      if (files.has(p)) continue;
      files.add(p);
      for (const e of graph.outgoing(nodeId.file(p), "imports")) next.push(graph.node(e.to)?.path as string);
    }
    frontier = next;
  }
  const kinds = new Set([...files].flatMap((p) => graph.outgoing(nodeId.file(p)).map((e) => e.kind)));
  if (kinds.has("writes")) return "db-write";
  if (kinds.has("calls-external")) return "external";
  if (kinds.has("reads")) return "db-read";
  return "unknown";
}

/** 한 시점의 그래프를 만드는 스택별 어댑터. 계약 5절의 Adapter. */
export interface GraphAdapter {
  name: string;
  version: string;
  detect(repo: RepoView, rev: string): boolean;
  /** 한 시점의 그래프와, 그 시점에서 해석하지 못한 것. */
  build(repo: RepoView, rev: string): { graph: Graph; unresolved: Unresolved[] };
  /** 기본은 서명 비교(diffOperations). 스택별로 더 정밀한 비교가 있으면 바꾼다. */
  diffOperations?(before: Graph, after: Graph): OperationDiff;
}

/** 그래프 어댑터를 엔진 어댑터로 감싼다. base·head 두 시점 그래프를 모두 만든다(계약 5절). */
export function fromGraphAdapter(ga: GraphAdapter, options: PropagationOptions & { view?: (repo: string) => RepoView } = {}): Adapter {
  const viewOf = options.view ?? gitRepoView;
  return {
    name: ga.name,
    version: ga.version,
    detect: (repo, head) => ga.detect(viewOf(repo), head),
    analyze: (ctx: AdapterContext): AdapterResult => {
      const view = viewOf(ctx.repo);
      const before = ga.build(view, ctx.base);
      const after = ga.build(view, ctx.head);
      return combine(ctx.changes, before.graph, after.graph, [...before.unresolved, ...after.unresolved], ga, options);
    },
  };
}

function combine(
  changes: readonly RawChange[],
  before: Graph,
  after: Graph,
  buildUnresolved: Unresolved[],
  ga: GraphAdapter,
  options: PropagationOptions,
): AdapterResult {
  const basePaths = changes.flatMap((c) =>
    c.status === "added" ? [] : c.status === "renamed" ? [c.previousPath as string] : [c.path],
  );
  const headPaths = changes.flatMap((c) => (c.status === "deleted" ? [] : [c.path]));
  const p0 = propagate(before, basePaths, options);
  const p1 = propagate(after, headPaths, options);

  // 역할은 변경 후 경로 기준으로 싣는다. 삭제·이름 변경 파일은 base 쪽 판정을 가져온다.
  const roles: Record<string, FileRole> = {};
  for (const c of changes) {
    const oldPath = c.status === "renamed" ? (c.previousPath as string) : c.path;
    const role = p1.roles[c.path] ?? p0.roles[oldPath];
    if (role) roles[c.path] = role;
  }

  // 한쪽에서 닿은 파일은 다른 쪽의 "닿지 않음"을 지운다.
  const roled = new Set(Object.keys(roles));
  const unresolved = [...buildUnresolved];
  for (const u of [...p0.unresolved, ...p1.unresolved]) {
    const headPath = changes.find((c) => c.path === u.path || c.previousPath === u.path)?.path ?? u.path;
    if (!roled.has(headPath)) unresolved.push({ ...u, path: headPath });
  }

  const diff = (ga.diffOperations ?? diffOperations)(before, after);
  const sigOps: ImpactedOperation[] = [];
  const defPath = (g: Graph, id: OperationId) =>
    sortBy(g.incoming(nodeId.operation(id), "defines").map((e) => g.node(e.from)?.path as string), (p) => p);
  for (const id of diff.added) {
    sigOps.push({ id, change: "added", nature: natureOf(after, id, options.maxImportDepth ?? DEFAULT_MAX_IMPORT_DEPTH), evidence: defPath(after, id).map((p) => ({ kind: "schema-diff", path: [p, id] })) });
  }
  for (const id of diff.removed) {
    sigOps.push({ id, change: "removed", nature: natureOf(before, id, options.maxImportDepth ?? DEFAULT_MAX_IMPORT_DEPTH), evidence: defPath(before, id).map((p) => ({ kind: "schema-diff", path: [p, id] })) });
  }
  for (const id of diff.changed) {
    sigOps.push({ id, change: "signature-changed", nature: natureOf(after, id, options.maxImportDepth ?? DEFAULT_MAX_IMPORT_DEPTH), evidence: defPath(after, id).map((p) => ({ kind: "schema-diff", path: [p, id] })) });
  }
  for (const op of sigOps) {
    // 정의 노드가 없는 연산도 근거 없이 버리지 않는다(누락 0). 연산 자체를 경로로 남긴다.
    if (op.evidence.length === 0) op.evidence.push({ kind: "schema-diff", path: [op.id] });
  }

  const tests = new Map<string, AffectedTest>();
  for (const t of [...p0.affectedTests, ...p1.affectedTests]) tests.set(`${t.path}\0${t.via}`, t);

  return {
    roles,
    operations: [...sigOps, ...p0.operations, ...p1.operations],
    affectedTests: [...tests.values()],
    unresolved,
  };
}
