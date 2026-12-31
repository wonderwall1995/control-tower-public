// 블랙박스 케이스 런타임 (REQ-0005). 공장이 산출 저장소의 _factory/runtime.ts로 복사한다. 고치지 않는다.
// 의존성이 없다(Node 24 이상: TypeScript 직접 실행, 전역 fetch, Headers.getSetCookie).
// 원본 설명: api-factory docs/design/blackbox-generation.md
//
// 케이스는 녹화에서 잘라 낸 요청 흐름이다. 앞 단계는 준비(세션·데이터 만들기), 마지막 단계가 검증 대상이다.
// - 쿠키는 케이스마다 새 쿠키 통에 담는다. 녹화한 쿠키 값은 케이스에 없다.
// - {{af:이름}}은 실행 중에 채운다. 앞 응답에서 받은 값(captures) 또는 실행마다 새로 만든 값(fresh)이다.
// - 결과: 검증 단계가 기대와 다르면 fail, 준비 단계나 연결이 실패하면 error다(D4 자동 분류).
import { appendFileSync } from "node:fs";
import { relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

export type Shape =
  | { type: "string" | "number" | "boolean" | "null" | "any" }
  | { type: "array"; items?: Shape }
  | { type: "object"; keys: Record<string, Shape> };

export interface CaseStep {
  method: string;
  /** {{af:이름}}을 포함할 수 있다. 채운 값은 경로 조각으로 인코딩한다. */
  path: string;
  query?: [string, string][];
  /** JSON 본문. 문자열 값 안의 {{af:이름}}을 채운다. */
  body?: unknown;
  /** 녹화된 상태. 준비 단계는 같은 종류(2xx 등)인지, 검증 단계는 같은 값인지 본다. */
  status: number;
  captures?: { name: string; pointer: string }[];
}

export interface CaseSpec {
  id: string;
  operation: string;
  client: string;
  headers: Record<string, string>;
  /** 실행마다 새 값으로 바꿀 클라이언트 생성 값: 이름 → 녹화된 값(형식 견본). */
  fresh: Record<string, string>;
  steps: CaseStep[];
  /** 검증 단계(마지막)의 응답 형태. 없으면 상태만 본다. */
  expectShape?: Shape;
}

export interface CaseResult {
  result: "pass" | "fail" | "error";
  detail?: string;
}

const MARK = /\{\{af:([A-Za-z0-9_]+)\}\}/g;

/** 녹화 값과 길이·문자 종류가 같은 새 값. 숫자·영문 대소문자·한글 음절만 바꾸고 나머지(@ . - 등)는 둔다. */
export function freshLike(sample: string, rand: () => number = Math.random): string {
  const pick = (from: number, size: number) => String.fromCharCode(from + Math.floor(rand() * size));
  let out = "";
  for (const ch of sample) {
    const c = ch.charCodeAt(0);
    if (c >= 48 && c <= 57) out += pick(48, 10);
    else if (c >= 97 && c <= 122) out += pick(97, 26);
    else if (c >= 65 && c <= 90) out += pick(65, 26);
    else if (c >= 0xac00 && c <= 0xd7a3) out += pick(0xac00, 0xd7a4 - 0xac00);
    else out += ch;
  }
  return out;
}

function fill(s: string, vars: Map<string, string>): string {
  return s.replace(MARK, (m, name: string) => {
    const v = vars.get(name);
    if (v === undefined) throw new SetupError(`값이 아직 없다: ${name}`);
    return v;
  });
}

function fillJson(v: unknown, vars: Map<string, string>): unknown {
  if (typeof v === "string") return fill(v, vars);
  if (Array.isArray(v)) return v.map((x) => fillJson(x, vars));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillJson(x, vars)]));
  return v;
}

/** JSON Pointer(RFC 6901)로 값을 꺼낸다. */
export function pointerGet(doc: unknown, pointer: string): unknown {
  if (pointer === "") return doc;
  let cur: unknown = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** 실제 응답이 녹화한 형태를 갖췄는지. 녹화에 있던 키·타입만 본다(새 키는 허용). 문제가 없으면 undefined. */
export function shapeMismatch(shape: Shape, v: unknown, at = "$"): string | undefined {
  if (shape.type === "any" || shape.type === "null") return undefined; // 녹화 때 null이면 타입을 모른다
  const actual = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
  if (actual !== shape.type) return `${at}: ${shape.type}이어야 하는데 ${actual}이다`;
  if (shape.type === "array" && shape.items && Array.isArray(v) && v.length) return shapeMismatch(shape.items, v[0], `${at}[0]`);
  if (shape.type === "object") {
    for (const [k, s] of Object.entries(shape.keys)) {
      const obj = v as Record<string, unknown>;
      if (!(k in obj)) return `${at}.${k}: 없다`;
      const m = shapeMismatch(s, obj[k], `${at}.${k}`);
      if (m) return m;
    }
  }
  return undefined;
}

class SetupError extends Error {}

const statusClass = (s: number) => Math.floor((s === 304 ? 200 : s) / 100);

export async function executeCase(spec: CaseSpec, baseUrl: string, rand: () => number = Math.random): Promise<CaseResult> {
  const vars = new Map<string, string>();
  for (const [name, sample] of Object.entries(spec.fresh)) vars.set(name, freshLike(sample, rand));
  const jar = new Map<string, string>();
  const last = spec.steps.length - 1;
  try {
    for (const [i, step] of spec.steps.entries()) {
      const isTarget = i === last;
      const path = step.path
        .split("/")
        .map((seg) => (seg.includes("{{af:") ? encodeURIComponent(fill(seg, vars)) : seg))
        .join("/");
      const url = new URL(path, baseUrl);
      for (const [k, v] of step.query ?? []) url.searchParams.append(k, fill(v, vars));
      const headers: Record<string, string> = { ...spec.headers };
      if (jar.size) headers["cookie"] = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      let body: string | undefined;
      if (step.body !== undefined) {
        body = JSON.stringify(fillJson(step.body, vars));
        headers["content-type"] = "application/json";
      }
      let res: Response;
      try {
        res = await fetch(url, { method: step.method, headers, redirect: "manual", ...(body === undefined ? {} : { body }) });
      } catch (e) {
        throw new SetupError(`${step.method} ${url.pathname} 연결 실패: ${(e as Error).message}`);
      }
      for (const c of res.headers.getSetCookie()) {
        const [pair = ""] = c.split(";");
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (value) jar.set(name, value);
        else jar.delete(name);
      }
      const text = await res.text();
      let json: unknown;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      const expected = step.status === 304 ? 200 : step.status;
      if (isTarget) {
        if (res.status !== expected) return { result: "fail", detail: `${step.method} ${url.pathname}: 상태 ${expected}이어야 하는데 ${res.status}이다` };
        if (spec.expectShape) {
          const m = shapeMismatch(spec.expectShape, json);
          if (m) return { result: "fail", detail: `${step.method} ${url.pathname}: 응답 형태 ${m}` };
        }
        return { result: "pass" };
      }
      if (statusClass(res.status) !== statusClass(step.status)) {
        throw new SetupError(`준비 단계 ${i + 1} ${step.method} ${url.pathname}: 상태 ${step.status}류여야 하는데 ${res.status}이다`);
      }
      for (const c of step.captures ?? []) {
        const v = pointerGet(json, c.pointer);
        if (typeof v !== "string" && typeof v !== "number") throw new SetupError(`준비 단계 ${i + 1}: ${c.pointer} 값이 없다`);
        vars.set(c.name, String(v));
      }
    }
    return { result: "error", detail: "검증 단계가 없다" };
  } catch (e) {
    return { result: "error", detail: (e as Error).message };
  }
}

/** 생성된 테스트 파일이 부른다. 결과를 FACTORY_RESULTS(JSONL)에 한 줄 남기고 node:test 결과로도 낸다. */
export function runCase(moduleUrl: string, spec: CaseSpec): void {
  test(spec.id, async () => {
    const baseUrl = process.env["FACTORY_BASE_URL"];
    if (!baseUrl) throw new Error("FACTORY_BASE_URL이 없다");
    const r = await executeCase(spec, baseUrl);
    const out = process.env["FACTORY_RESULTS"];
    if (out) {
      const file = relative(process.cwd(), fileURLToPath(moduleUrl)).replaceAll("\\", "/");
      appendFileSync(out, JSON.stringify({ file, case: spec.id, ...r }) + "\n");
    }
    if (r.result !== "pass") throw new Error(`${r.result}: ${r.detail ?? ""}`);
  });
}
