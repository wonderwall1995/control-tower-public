// 명세 비교: API 명세 문서(GraphQL SDL, OpenAPI 등)의 두 시점을 비교한다. 스택과 무관하다.
// 원본 설명: docs/design/impact-engine-contract.md 5.2절.
// 어댑터는 명세를 파싱해 SpecModel만 만든다. 서명 비교·참조 타입 추적·근거 경로는 여기서 한다.
import { sortBy } from "./canonical.ts";
import type { ImpactedOperation, OperationId, Unresolved } from "./contract.ts";
import type { Adapter, AdapterContext, AdapterResult } from "./engine.ts";
import { gitRepoView, type RepoView } from "./git.ts";

export interface SpecItem {
  /** 이 항목이 정의된 명세 파일(저장소 상대 경로). */
  file: string;
  /** 정규화한 자기 모양. 설명·주석처럼 동작과 무관한 것은 넣지 않는다. 같으면 바뀌지 않은 것이다. */
  shape: string;
  /** 직접 참조하는 타입 이름. */
  refs: readonly string[];
}

/** 한 시점의 명세. 연산과 연산이 참조하는 타입. */
export interface SpecModel {
  operations: ReadonlyMap<OperationId, SpecItem>;
  types: ReadonlyMap<string, SpecItem>;
}

export const typeRef = (name: string) => `type:${name}`;

/** 연산에서 참조를 너비 우선으로 따라가 닿는 타입마다 최단 경로(연산 쪽부터)를 낸다. */
function closure(model: SpecModel, op: SpecItem): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  let frontier: [string, string[]][] = sortBy([...new Set(op.refs)], (r) => r).map((r) => [r, [r]]);
  while (frontier.length > 0) {
    const next: [string, string[]][] = [];
    for (const [name, trail] of frontier) {
      if (seen.has(name)) continue;
      seen.set(name, trail);
      const t = model.types.get(name);
      if (!t) continue;
      for (const r of sortBy([...new Set(t.refs)], (x) => x)) if (!seen.has(r)) next.push([r, [...trail, r]]);
    }
    frontier = next;
  }
  return seen;
}

const shapeOf = (model: SpecModel, name: string) => model.types.get(name)?.shape;

/**
 * 두 시점의 명세를 비교해 영향 연산을 낸다.
 * - 연산 자체의 모양이 바뀌었거나, 연산이 (간접으로) 참조하는 타입이 바뀌면 signature-changed다.
 * - 근거 경로는 "바뀐 것 → … → 연산" 순서다. 예: [schema.graphql, type:OrderItem, type:Order, graphql:Query.order]
 */
export function diffSpecs(before: SpecModel, after: SpecModel): ImpactedOperation[] {
  const out: ImpactedOperation[] = [];
  const ids = sortBy([...new Set([...before.operations.keys(), ...after.operations.keys()])], (x) => x);
  for (const id of ids) {
    const b = before.operations.get(id);
    const a = after.operations.get(id);
    if (!b && a) {
      out.push({ id, change: "added", nature: "unknown", evidence: [{ kind: "schema-diff", path: [a.file, id] }] });
      continue;
    }
    if (b && !a) {
      out.push({ id, change: "removed", nature: "unknown", evidence: [{ kind: "schema-diff", path: [b.file, id] }] });
      continue;
    }
    if (!a || !b) continue;

    const evidence: ImpactedOperation["evidence"] = [];
    if (a.shape !== b.shape) evidence.push({ kind: "schema-diff", path: [a.file, id] });
    const ca = closure(after, a);
    const cb = closure(before, b);
    for (const name of sortBy([...new Set([...ca.keys(), ...cb.keys()])], (x) => x)) {
      // 연산 자체의 참조 목록이 바뀐 경우는 위의 shape 비교가 이미 잡는다. 여기서는 타입 내용 변화만 본다.
      const sa = ca.has(name) ? shapeOf(after, name) : undefined;
      const sb = cb.has(name) ? shapeOf(before, name) : undefined;
      if (sa === sb) continue;
      if (!ca.has(name) || !cb.has(name)) continue; // 닿는 타입 집합 변화는 다른 타입 shape 변화로 이미 드러난다
      const trail = (ca.get(name) as string[]).slice().reverse().map(typeRef);
      const file = after.types.get(name)?.file ?? before.types.get(name)?.file ?? a.file;
      evidence.push({ kind: "schema-diff", path: [file, ...trail, id] });
    }
    if (evidence.length > 0) out.push({ id, change: "signature-changed", nature: "unknown", evidence });
  }
  return out;
}

/** 명세 어댑터: 한 시점의 명세 파일을 찾아 SpecModel로 만든다. */
export interface SpecAdapter {
  name: string;
  version: string;
  /** 이 시점에서 명세 파일 후보 경로(정렬). 비어 있으면 이 시점에 명세가 없다. */
  specFiles(view: RepoView, rev: string): string[];
  /**
   * complete=false이면 명세 일부를 해석하지 못해 모델이 불완전하다는 뜻이다.
   * 그때 비교하면 거짓 추가·삭제가 나오므로, 비교하지 않고 미해결만 보고한다.
   */
  build(view: RepoView, rev: string, files: readonly string[]): SpecBuild;
}

export interface SpecBuild {
  model: SpecModel;
  unresolved: Unresolved[];
  complete: boolean;
}

const EMPTY: SpecBuild = { model: { operations: new Map(), types: new Map() }, unresolved: [], complete: true };

/** 명세 어댑터를 엔진 어댑터로 감싼다. base·head 중 한쪽에만 명세가 있어도(전부 추가·삭제) 동작한다. */
export function fromSpecAdapter(sa: SpecAdapter, options: { view?: (repo: string) => RepoView } = {}): Adapter {
  const viewOf = options.view ?? gitRepoView;
  return {
    name: sa.name,
    version: sa.version,
    detect: (repo, head, base) => {
      const view = viewOf(repo);
      return sa.specFiles(view, head).length > 0 || (base !== undefined && sa.specFiles(view, base).length > 0);
    },
    analyze: (ctx: AdapterContext): AdapterResult => {
      const view = viewOf(ctx.repo);
      const fb = sa.specFiles(view, ctx.base);
      const fa = sa.specFiles(view, ctx.head);
      const changed = new Set(ctx.changes.flatMap((c) => (c.previousPath ? [c.path, c.previousPath] : [c.path])));
      const roles: AdapterResult["roles"] = {};
      for (const c of ctx.changes) {
        if (fa.includes(c.path) || fb.includes(c.path) || (c.previousPath !== undefined && fb.includes(c.previousPath))) {
          roles[c.path] = "schema";
        }
      }
      // 명세 파일이 하나도 바뀌지 않았으면 파싱하지 않는다(결과는 같고 비용만 든다).
      if (![...fb, ...fa].some((f) => changed.has(f))) {
        return { roles, operations: [], affectedTests: [], unresolved: [] };
      }
      const before = fb.length ? sa.build(view, ctx.base, fb) : EMPTY;
      const after = fa.length ? sa.build(view, ctx.head, fa) : EMPTY;
      const comparable = before.complete && after.complete;
      return {
        roles,
        operations: comparable ? diffSpecs(before.model, after.model) : [],
        affectedTests: [],
        unresolved: [...before.unresolved, ...after.unresolved],
      };
    },
  };
}
