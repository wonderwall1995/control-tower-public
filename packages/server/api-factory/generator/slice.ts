// 녹화 조각내기: 녹화(RECORDER_EXCHANGE)에서 한 요청을 다시 보내는 데 필요한 앞 요청만 골라 케이스 흐름을 만든다.
// 원본 설명: docs/design/blackbox-generation.md 3절
//
// 의존 다섯 가지
//  1. 쿠키: 이 요청이 보낸 쿠키 쌍(해시)을 Set-Cookie로 준 가장 가까운 앞 요청
//  2. 세션 상태: 같은 쿠키로 가장 최근에 "세션을 여는 연산"(로그인 등)을 보낸 요청
//  3. 응답 값: 이 요청의 id 같은 값(경로 조각·쿼리·본문)이 처음 나타난 응답 → 실행 중에 받아 쓴다(capture)
//  4. 같은 엔터티를 바꾼 쓰기: 3의 id를 앞에서 함께 쓴 성공한 쓰기(입금 등)
//  5. 클라이언트가 만든 값: 이 요청의 값이 처음 나타난 앞의 쓰기 요청 → 실행마다 새 값으로 바꾼다(fresh)
// 값의 모양(언어·형식)은 보지 않는다. 녹화 안에서 값이 어디서 생기고 어디서 다시 쓰이는지만 본다.
import { isIdLike, operationsOf, type ObservationEntry } from "../observer-node/index.ts";

import type { CaseStep, Shape } from "./runtime/runtime.ts";

export const MAX_STEPS = 40;
/**
 * 같은 연산·같은 키로 이만큼 이상의 성공한 요청에 나온 값은 상수(열거값 등)로 보고 새 값으로 바꾸지 않는다.
 * 실패한 요청은 세지 않는다. E2E는 같은 값으로 중복 가입(409)을 일부러 시험하기도 한다.
 */
const CONSTANT_MIN = 2;
const SUBSTR_MIN = 6;
const TOKEN = /[A-Za-z0-9_-]{6,}/g;
const WRITE = new Set(["POST", "PUT", "PATCH"]);
const okStatus = (s: number) => s >= 200 && s < 400;

interface Leaf {
  value: string;
  pointer: string;
  key: string;
}

const esc = (k: string) => k.replaceAll("~", "~0").replaceAll("/", "~1");

function parseJson(s: string | undefined): unknown {
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

function collect(doc: unknown, numbers: boolean, pointer = "", key = "", out: Leaf[] = []): Leaf[] {
  if (typeof doc === "string" && doc !== "") out.push({ value: doc, pointer, key });
  else if (numbers && typeof doc === "number" && Number.isInteger(doc)) out.push({ value: String(doc), pointer, key });
  else if (Array.isArray(doc)) doc.forEach((v, i) => collect(v, numbers, `${pointer}/${i}`, key, out));
  else if (doc !== null && typeof doc === "object") for (const [k, v] of Object.entries(doc)) collect(v, numbers, `${pointer}/${esc(k)}`, k, out);
  return out;
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

interface Analyzed {
  e: ObservationEntry;
  op: string;
  segments: string[];
  query: [string, string][];
  body: unknown;
  /** 요청 쪽 값: 경로 조각, 쿼리 값, 본문 문자열. key는 본문 키(그 밖은 ""). */
  reqVals: Leaf[];
  res: unknown;
  resLeaves: Leaf[];
}

export interface TraceIndex {
  items: Analyzed[];
  resIndex: Map<string, { i: number; pointer: string }[]>;
  firstSeen: Map<string, number>;
  origin: Map<string, number>;
  constantKeys: Map<string, number>;
  cookieSetters: Map<string, number[]>;
  /** 쿠키 해시 → 그 쿠키로 보냈거나 그 쿠키를 받은 "세션을 여는 연산" 요청들. */
  sessionOpeners: Map<string, number[]>;
  /** id 같은 값 → 그 값을 요청에 쓴 성공한 쓰기 요청들(POST·PUT·PATCH·DELETE). */
  writesById: Map<string, number[]>;
}

export function indexTrace(entries: readonly ObservationEntry[], graphqlPaths: readonly string[]): TraceIndex {
  const items: Analyzed[] = entries.map((e) => {
    const segments = e.path.split("/").map(decode);
    const query = e.query ? [...new URLSearchParams(e.query)] : [];
    const body = parseJson(e.body);
    const res = parseJson(e.resBody);
    const reqVals: Leaf[] = [
      ...segments.filter(Boolean).map((value) => ({ value, pointer: "", key: "" })),
      ...query.map(([, value]) => ({ value, pointer: "", key: "" })).filter((l) => l.value !== ""),
      ...collect(body, false),
    ];
    return { e, op: operationsOf(e, graphqlPaths).join("+"), segments, query, body, reqVals, res, resLeaves: collect(res, true) };
  });
  const resIndex = new Map<string, { i: number; pointer: string }[]>();
  const firstSeen = new Map<string, number>();
  const origin = new Map<string, number>();
  const constantKeys = new Map<string, number>();
  const cookieSetters = new Map<string, number[]>();
  items.forEach((it, i) => {
    for (const l of it.reqVals) if (!firstSeen.has(l.value)) firstSeen.set(l.value, i);
    if (WRITE.has(it.e.method.toUpperCase()) && okStatus(it.e.status)) {
      for (const l of collect(it.body, false)) {
        if (firstSeen.get(l.value) === i && !origin.has(l.value)) origin.set(l.value, i);
      }
    }
    if (okStatus(it.e.status)) {
      for (const l of collect(it.body, false)) {
        const k = `${it.op}\0${l.key}\0${l.value}`;
        constantKeys.set(k, (constantKeys.get(k) ?? 0) + 1);
      }
    }
    for (const l of it.resLeaves) {
      if (!firstSeen.has(l.value)) firstSeen.set(l.value, i);
      if (!resIndex.has(l.value)) resIndex.set(l.value, []);
      resIndex.get(l.value)!.push({ i, pointer: l.pointer });
    }
    for (const h of it.e.cookieOut ?? []) {
      if (!cookieSetters.has(h)) cookieSetters.set(h, []);
      cookieSetters.get(h)!.push(i);
    }
  });
  // 세션을 여는 연산: 녹화에서 한 번이라도 성공하며 쿠키를 준 연산(로그인 등). 경로 이름은 보지 않는다.
  // 같은 쿠키로 사용자를 바꿔 다시 로그인하면 서버가 새 쿠키를 주지 않을 수 있어, 쿠키를 준 요청만으로는 세션 상태를 모른다.
  const sessionOps = new Set(items.filter((it) => okStatus(it.e.status) && it.e.cookieOut?.length).map((it) => it.op));
  const sessionOpeners = new Map<string, number[]>();
  items.forEach((it, i) => {
    if (!sessionOps.has(it.op) || !okStatus(it.e.status)) return;
    for (const h of new Set([...(it.e.cookieIn ?? []), ...(it.e.cookieOut ?? [])])) {
      if (!sessionOpeners.has(h)) sessionOpeners.set(h, []);
      sessionOpeners.get(h)!.push(i);
    }
  });
  const writesById = new Map<string, number[]>();
  items.forEach((it, i) => {
    if (!(WRITE.has(it.e.method.toUpperCase()) || it.e.method.toUpperCase() === "DELETE") || !okStatus(it.e.status)) return;
    const ids = new Set<string>();
    for (const l of it.reqVals) {
      if (isIdLike(l.value)) ids.add(l.value);
      else if (l.value.length > SUBSTR_MIN) for (const m of l.value.matchAll(TOKEN)) if (isIdLike(m[0])) ids.add(m[0]);
    }
    for (const v of ids) {
      if (!writesById.has(v)) writesById.set(v, []);
      writesById.get(v)!.push(i);
    }
  });
  return { items, resIndex, firstSeen, origin, constantKeys, cookieSetters, sessionOpeners, writesById };
}

/**
 * 서버가 만든 값은 처음 나타난 응답(만든 응답)에서 받는다. 나중의 목록 조회에서 받으면
 * 실행 때 목록의 내용·순서가 달라 위치(/results/0/id)가 어긋난다.
 */
function firstBefore<T extends { i: number }>(list: readonly T[] | undefined, i: number): T | undefined {
  const first = list?.[0];
  return first && first.i < i ? first : undefined;
}

function latestBefore<T extends { i: number }>(list: readonly T[] | undefined, i: number): T | undefined {
  if (!list) return undefined;
  for (let j = list.length - 1; j >= 0; j--) if (list[j]!.i < i) return list[j];
  return undefined;
}

/** v가 원천 요청 i0에서 상수(열거값 등)처럼 쓰였는지. */
function constantLike(ix: TraceIndex, v: string, i0: number): boolean {
  const it = ix.items[i0]!;
  return collect(it.body, false).some((l) => l.value === v && (ix.constantKeys.get(`${it.op}\0${l.key}\0${v}`) ?? 0) >= CONSTANT_MIN);
}

interface Binding {
  value: string;
  producer: number;
  pointer: string;
  whole: boolean;
}

interface Needs {
  deps: Set<number>;
  bindings: Binding[];
  fresh: Set<string>;
  unresolvedCookies: number;
}

function needsOf(ix: TraceIndex, i: number): Needs {
  const it = ix.items[i]!;
  const n: Needs = { deps: new Set(), bindings: [], fresh: new Set(), unresolvedCookies: 0 };
  for (const h of it.e.cookieIn ?? []) {
    const k = latestBefore((ix.cookieSetters.get(h) ?? []).map((x) => ({ i: x })), i);
    if (k) n.deps.add(k.i);
    else n.unresolvedCookies++;
    // 같은 쿠키로 가장 최근에 세션을 연 요청(다시 로그인 등)도 필요하다
    const s = latestBefore((ix.sessionOpeners.get(h) ?? []).map((x) => ({ i: x })), i);
    if (s && s.i !== i) n.deps.add(s.i);
  }
  for (const l of it.reqVals) {
    const v = l.value;
    const o = ix.origin.get(v);
    if (o !== undefined && o < i && !constantLike(ix, v, o)) {
      n.deps.add(o);
      n.fresh.add(v);
      continue;
    }
    if (isIdLike(v)) {
      const b = firstBefore(ix.resIndex.get(v), i);
      if (b) {
        n.deps.add(b.i);
        n.bindings.push({ value: v, producer: b.i, pointer: b.pointer, whole: true });
        continue;
      }
    }
    // 긴 문자열 안의 id(GraphQL 질의의 인라인 인자 등)
    if (v.length > SUBSTR_MIN) {
      for (const m of v.matchAll(TOKEN)) {
        const t = m[0];
        if (t === v || !isIdLike(t)) continue;
        const b = firstBefore(ix.resIndex.get(t), i);
        if (b) {
          n.deps.add(b.i);
          n.bindings.push({ value: t, producer: b.i, pointer: b.pointer, whole: false });
        }
      }
    }
  }
  // 같은 엔터티의 상태를 바꾼 앞의 쓰기 요청(계좌에 입금 등). 이 요청이 쓰는 서버 id를 함께 쓴 성공한 쓰기다.
  for (const b of n.bindings) {
    for (const j of ix.writesById.get(b.value) ?? []) if (j < i && j !== b.producer) n.deps.add(j);
  }
  return n;
}

/** 쓰기 요청이 스스로 만든 값 중 응답에도 나온 값(사용자 이름 등). 다시 실행할 때 충돌하지 않게 새 값으로 바꾼다. */
function ownFresh(ix: TraceIndex, i: number): string[] {
  const it = ix.items[i]!;
  if (!WRITE.has(it.e.method.toUpperCase()) || !okStatus(it.e.status)) return [];
  const echoed = new Set(it.resLeaves.map((l) => l.value));
  return collect(it.body, false)
    .map((l) => l.value)
    .filter((v) => ix.origin.get(v) === i && echoed.has(v) && !constantLike(ix, v, i));
}

export function shapeOf(v: unknown, depth = 0): Shape {
  if (v === null) return { type: "null" };
  if (Array.isArray(v)) return depth >= 4 || !v.length ? { type: "array" } : { type: "array", items: shapeOf(v[0], depth + 1) };
  if (typeof v === "object") {
    if (depth >= 4) return { type: "any" };
    return { type: "object", keys: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shapeOf(x, depth + 1)])) };
  }
  if (typeof v === "string") return { type: "string" };
  if (typeof v === "number") return { type: "number" };
  if (typeof v === "boolean") return { type: "boolean" };
  return { type: "any" };
}

export interface Flow {
  /** 녹화 순번(seq). 근거 추적용. */
  seqs: number[];
  steps: CaseStep[];
  fresh: Record<string, string>;
  expectShape?: Shape;
  /** 출처를 찾지 못한 보낸 쿠키 수. 0이 아니면 세션을 재현하지 못할 수 있다. */
  unresolvedCookies: number;
}

export type SliceResult = { ok: true; flow: Flow } | { ok: false; reason: string };

/** 녹화의 target번째 요청을 마지막 단계로 하는 흐름을 만든다. */
export function sliceFor(ix: TraceIndex, target: number): SliceResult {
  const needs = new Map<number, Needs>();
  const work = [target];
  while (work.length) {
    const i = work.pop()!;
    if (needs.has(i)) continue;
    if (ix.items[i]!.e.streaming) return { ok: false, reason: `스트리밍 응답(seq ${ix.items[i]!.e.seq})에 의존한다` };
    const n = needsOf(ix, i);
    needs.set(i, n);
    if (needs.size > MAX_STEPS) return { ok: false, reason: `준비 단계가 ${MAX_STEPS}개를 넘는다` };
    for (const d of n.deps) if (!needs.has(d)) work.push(d);
  }
  const order = [...needs.keys()].sort((a, b) => a - b);

  // 이름 붙이기: 새 값(f1..)과 받은 값(c1..). 처음 쓰이는 순서대로 붙여 결정적이다.
  const freshValues = new Set<string>();
  for (const i of order) {
    for (const v of needs.get(i)!.fresh) freshValues.add(v);
    for (const v of ownFresh(ix, i)) freshValues.add(v);
  }
  const freshName = new Map<string, string>();
  const capName = new Map<string, string>();
  const captures = new Map<number, { name: string; pointer: string }[]>();
  const nameFresh = (v: string) => {
    if (!freshName.has(v)) freshName.set(v, `f${freshName.size + 1}`);
    return freshName.get(v)!;
  };
  const nameCap = (b: Binding) => {
    const key = `${b.producer}\0${b.pointer}`;
    if (!capName.has(key)) {
      const name = `c${capName.size + 1}`;
      capName.set(key, name);
      if (!captures.has(b.producer)) captures.set(b.producer, []);
      captures.get(b.producer)!.push({ name, pointer: b.pointer });
    }
    return capName.get(key)!;
  };

  const steps: CaseStep[] = order.map((i) => {
    const it = ix.items[i]!;
    const n = needs.get(i)!;
    // 이 단계에서 바꿀 값: 받은 값(이 단계가 쓰는 것)과 새 값(흐름 전체)
    const whole = new Map<string, string>();
    const sub: [string, string][] = [];
    for (const b of n.bindings) {
      const name = nameCap(b);
      if (b.whole) whole.set(b.value, name);
      else sub.push([b.value, name]);
    }
    for (const v of freshValues) {
      if (whole.has(v)) continue;
      const name = nameFresh(v);
      whole.set(v, name);
      if (v.length >= SUBSTR_MIN) sub.push([v, name]);
    }
    sub.sort((a, b) => b[0].length - a[0].length);
    const mark = (s: string): string => {
      const w = whole.get(s);
      if (w) return `{{af:${w}}}`;
      let out = s;
      for (const [v, name] of sub) if (out.includes(v)) out = out.split(v).join(`{{af:${name}}}`);
      return out;
    };
    const markJson = (v: unknown): unknown =>
      typeof v === "string"
        ? mark(v)
        : Array.isArray(v)
          ? v.map(markJson)
          : v !== null && typeof v === "object"
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, markJson(x)]))
            : v;
    const step: CaseStep = {
      method: it.e.method.toUpperCase(),
      path: it.segments.map((s) => (s === "" ? "" : mark(s).includes("{{af:") ? mark(s) : encodeURIComponent(s))).join("/"),
      status: it.e.status,
    };
    if (it.query.length) step.query = it.query.map(([k, v]) => [k, mark(v)]);
    if (it.body !== undefined) step.body = markJson(it.body);
    return step;
  });
  order.forEach((i, j) => {
    const c = captures.get(i);
    if (c) steps[j]!.captures = c;
  });

  const t = ix.items[target]!;
  const flow: Flow = {
    seqs: order.map((i) => ix.items[i]!.e.seq),
    steps,
    fresh: Object.fromEntries([...freshName].map(([v, name]) => [name, v])),
    unresolvedCookies: order.reduce((s, i) => s + needs.get(i)!.unresolvedCookies, 0),
  };
  if (t.res !== undefined) flow.expectShape = shapeOf(t.res);
  return { ok: true, flow };
}

/** 연산의 녹화 사례 중 다시 보내기 좋은 것(2xx 우선, 304 제외, 준비 단계가 가장 적은 것)을 고른다. */
export function bestFlow(ix: TraceIndex, operation: string, graphqlPaths: readonly string[], tries = 10): SliceResult {
  const all = ix.items
    .map((it, i) => ({ it, i }))
    .filter(({ it }) => !it.e.streaming && operationsOf(it.e, graphqlPaths).includes(operation));
  if (!all.length) return { ok: false, reason: "녹화에 이 연산의 요청이 없다" };
  const preferred = all.filter(({ it }) => it.e.status >= 200 && it.e.status < 300);
  const pool = (preferred.length ? preferred : all.filter(({ it }) => it.e.status !== 304)).slice(0, tries);
  if (!pool.length) return { ok: false, reason: "다시 보낼 수 있는 사례가 없다(304뿐)" };
  let best: SliceResult | undefined;
  let lastReason = "";
  for (const { i } of pool) {
    const r = sliceFor(ix, i);
    if (!r.ok) {
      lastReason = r.reason;
      continue;
    }
    if (!best || (best.ok && r.flow.steps.length < best.flow.steps.length)) best = r;
  }
  return best ?? { ok: false, reason: lastReason };
}
