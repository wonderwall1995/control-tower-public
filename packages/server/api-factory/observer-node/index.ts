// 실행 관측 지도와 관측 어댑터. 원본 설명: docs/design/runtime-observation.md
// 녹화기(recorder.mjs)가 남긴 요청별 실행 파일을 "연산 → 실행 파일" 지도로 묶는다.
// 관측 어댑터는 그 지도로 "바뀐 파일을 실행하는 연산"을 낸다. 명세로 알 수 없는 구현 변경(D13 ③)을 메운다.
import { graphqlRootOperations } from "../adapter-graphql/index.ts";
import { createHash } from "node:crypto";

import { canonicalJson, sortBy, type Adapter, type AdapterContext, type AdapterResult, type ImpactedOperation } from "../core/index.ts";

export const OBSERVER_VERSION = "0.1.0";

export interface ObservationEntry {
  seq: number;
  method: string;
  path: string;
  status: number;
  files: string[];
  streaming?: boolean;
  /** 요청 본문(GraphQL 경로, 또는 RECORDER_EXCHANGE일 때 JSON 본문). */
  body?: string;
  /** RECORDER_EXCHANGE일 때만: 쿼리 문자열(? 뒤), JSON 응답 본문, 보낸·받은 쿠키 쌍의 해시. */
  query?: string;
  resBody?: string;
  cookieIn?: string[];
  cookieOut?: string[];
}

export interface ObservedOperation {
  id: string;
  requests: number;
  statuses: Record<string, number>;
  files: { path: string; hits: number }[];
}

export interface ObservationMap {
  formatVersion: 1;
  observer: string;
  /** 관측한 대상 커밋. 이 지도가 어느 시점의 구조인지 남긴다(6절의 시점 편향). 이전 지도에는 없다. */
  rev?: string;
  requests: number;
  streaming: number;
  /** 거의 모든 요청에서 실행된 공용 파일(미들웨어 등). 연산별 files에서는 뺐다. */
  baseline: string[];
  operations: ObservedOperation[];
}

/** 지도의 정규화 JSON sha256. 기록 DB(D8)가 이 값으로 관측을 식별한다. 줄 끝·키 순서와 무관하다. */
export function mapSha256(map: ObservationMap): string {
  return createHash("sha256").update(canonicalJson(map)).digest("hex");
}

export function parseObservations(jsonl: string): ObservationEntry[] {
  return jsonl
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as ObservationEntry);
}

const ID_SEGMENT = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{16,}$/i,
];
/** 경로에 쓰는 일반 단어 형태: camelCase, kebab-case, snake_case(소문자로 시작). */
// 중첩 반복 없는 검사로 나눠 쓴다(원래 /^[a-z]+(?:[A-Z][a-z]+)*$|^[a-z]+(?:[-_][a-z]+)+$/와 같은 뜻).
const isCamel = (s: string) => /^[a-z][A-Za-z]*$/.test(s) && !/[A-Z](?![a-z])/.test(s);
const isSeparated = (s: string) => /^[a-z][a-z_-]*[a-z]$/.test(s) && /[-_]/.test(s) && !/[-_]{2}/.test(s);
const WORD = { test: (s: string) => isCamel(s) || isSeparated(s) };
/** shortid·nanoid 같은 무작위 id: 6자 이상이고 일반 단어 형태가 아니다(숫자가 없어도 된다). */
const isRandomId = (s: string) => /^[A-Za-z0-9_-]{6,}$/.test(s) && !WORD.test(s);

/** 경로 조각이나 값이 id처럼 보이는지(숫자, uuid, 긴 16진수, 무작위 문자열). 휴리스틱이다. */
export const isIdLike = (s: string): boolean => ID_SEGMENT.some((r) => r.test(s)) || isRandomId(s);

/** 명세가 없는 REST 경로의 id 부분을 {id}로 바꾼다. 휴리스틱이라 틀릴 수 있다(설계 문서 참조). */
export function normalizePath(path: string): string {
  return path
    .split("/")
    .map((seg) => {
      const s = decodeURIComponent(seg);
      return isIdLike(s) ? "{id}" : seg;
    })
    .join("/");
}

/** 한 요청이 실행한 연산 id. GraphQL 경로면 본문의 루트 필드, 아니면 http:METHOD 경로다. */
export function operationsOf(e: ObservationEntry, graphqlPaths: readonly string[]): string[] {
  if (graphqlPaths.includes(e.path) && e.body) {
    try {
      const b = JSON.parse(e.body) as { query?: string; operationName?: string };
      const ops = b.query ? graphqlRootOperations(b.query, b.operationName ?? undefined) : [];
      if (ops.length) return ops;
    } catch {
      // 본문을 읽지 못하면 아래의 HTTP 연산으로 남긴다
    }
  }
  return [`http:${e.method.toUpperCase()} ${normalizePath(e.path)}`];
}

export interface MapOptions {
  graphqlPaths?: readonly string[];
  /** 관측한 대상 커밋. */
  rev?: string;
  /**
   * 관측된 서로 다른 연산 중 이 비율 이상에서 실행된 파일을 공용 파일로 본다.
   * 요청 수로 세면 같은 연산을 반복 호출하는 E2E에서 그 연산의 전용 파일이 공용으로 잘못 분류된다.
   */
  baselineRatio?: number;
  /** 공용 파일을 정하려면 최소 이만큼의 서로 다른 연산이 관측돼야 한다. */
  baselineMinOperations?: number;
}

export function buildObservationMap(entries: readonly ObservationEntry[], o: MapOptions = {}): ObservationMap {
  const graphqlPaths = o.graphqlPaths ?? [];
  const ratio = o.baselineRatio ?? 0.9;
  const normal = entries.filter((e) => !e.streaming);
  // 스트리밍 응답은 머리글까지만 기록돼 공용 파일 판정에서 뺀다.
  const fileOps = new Map<string, Set<string>>();
  const opIds = new Set<string>();
  for (const e of normal) {
    for (const id of operationsOf(e, graphqlPaths)) {
      opIds.add(id);
      for (const f of e.files) {
        if (!fileOps.has(f)) fileOps.set(f, new Set());
        fileOps.get(f)!.add(id);
      }
    }
  }
  const baseline =
    opIds.size >= (o.baselineMinOperations ?? 5)
      ? sortBy([...fileOps].filter(([, s]) => s.size / opIds.size >= ratio).map(([f]) => f), (f) => f)
      : [];
  const base = new Set(baseline);

  const ops = new Map<string, { requests: number; statuses: Map<string, number>; files: Map<string, number> }>();
  for (const e of entries) {
    for (const id of operationsOf(e, graphqlPaths)) {
      let op = ops.get(id);
      if (!op) ops.set(id, (op = { requests: 0, statuses: new Map(), files: new Map() }));
      op.requests++;
      op.statuses.set(String(e.status), (op.statuses.get(String(e.status)) ?? 0) + 1);
      for (const f of new Set(e.files)) if (!base.has(f)) op.files.set(f, (op.files.get(f) ?? 0) + 1);
    }
  }
  return {
    formatVersion: 1,
    observer: `node-v8@${OBSERVER_VERSION}`,
    ...(o.rev === undefined ? {} : { rev: o.rev }),
    requests: entries.length,
    streaming: entries.length - normal.length,
    baseline,
    operations: sortBy([...ops], ([id]) => id).map(([id, op]) => ({
      id,
      requests: op.requests,
      statuses: Object.fromEntries(sortBy([...op.statuses], ([k]) => k)),
      files: sortBy([...op.files], ([f]) => f).map(([path, hits]) => ({ path, hits })),
    })),
  };
}

/**
 * 관측 지도로 영향 연산을 내는 엔진 어댑터.
 * 바뀐 파일을 실행한 연산은 behavior-may-change, 근거는 observed-execution [파일, 연산]이다.
 * 공용 파일이 바뀌면 관측된 연산 전부가 영향이다(근거 [파일, "(baseline)", 연산]). 과대 보고는 허용한다(계약 규칙 4).
 * 지도는 한 시점에서 관측한 것이다. 다른 시점의 diff에 쓰면 그 사이의 구조 변화만큼 어긋난다.
 */
export function observationAdapter(map: ObservationMap, name = "observed"): Adapter {
  const byFile = new Map<string, string[]>();
  for (const op of map.operations) for (const f of op.files) byFile.set(f.path, [...(byFile.get(f.path) ?? []), op.id]);
  const base = new Set(map.baseline);
  const allOps = map.operations.map((o) => o.id);
  return {
    name,
    version: OBSERVER_VERSION,
    detect: () => map.operations.length > 0,
    analyze: (ctx: AdapterContext): AdapterResult => {
      const roles: AdapterResult["roles"] = {};
      const ops = new Map<string, ImpactedOperation>();
      const add = (id: string, path: string[]) => {
        const prev = ops.get(id);
        const ev = { kind: "observed-execution" as const, path };
        if (prev) prev.evidence.push(ev);
        else ops.set(id, { id, change: "behavior-may-change", nature: "unknown", evidence: [ev] });
      };
      for (const c of ctx.changes) {
        for (const p of c.previousPath ? [c.path, c.previousPath] : [c.path]) {
          if (base.has(p)) {
            roles[c.path] = "reachable-source";
            for (const id of allOps) add(id, [p, "(baseline)", id]);
          }
          for (const id of byFile.get(p) ?? []) {
            roles[c.path] = "reachable-source";
            add(id, [p, id]);
          }
        }
      }
      return { roles, operations: sortBy([...ops.values()], (o) => o.id), affectedTests: [], unresolved: [] };
    },
  };
}
