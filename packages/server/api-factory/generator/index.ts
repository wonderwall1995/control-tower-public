// 블랙박스 케이스 생성기 (REQ-0005, D16·D17). 원본 설명: docs/design/blackbox-generation.md
// 1차 생성기(trace-slice)는 결정적이다. AI 생성기는 같은 CaseGenerator 인터페이스로 나중에 붙인다(D6·D17).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalJson, sortBy } from "../core/index.ts";
import type { ObservationEntry } from "../observer-node/index.ts";

import type { CaseSpec } from "./runtime/runtime.ts";
import { clientUsage, type ClientProfile } from "./clients.ts";
import { bestFlow, indexTrace } from "./slice.ts";

export { checkClient, clientUsage, pathTemplate, scanLiterals, type ClientProfile, type ClientUsage } from "./clients.ts";
export { bestFlow, indexTrace, MAX_STEPS, shapeOf, sliceFor, type Flow, type SliceResult } from "./slice.ts";
export type { CaseSpec, CaseStep, Shape } from "./runtime/runtime.ts";

export const GENERATOR_VERSION = "0.1.0";
export const RUNTIME_PATH = "_factory/runtime.ts";
const RUNTIME_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "./runtime/runtime.ts");

export interface GenerateInput {
  /** 케이스를 만들 연산(영향 연산 또는 관측 연산 전부). */
  operations: readonly string[];
  entries: readonly ObservationEntry[];
  graphqlPaths: readonly string[];
  clients: readonly ClientProfile[];
  /** 근거로 쓴 관측 지도의 sha256. 생성 파일 머리말에 남긴다. */
  mapSha256: string;
}

export interface CaseDraft {
  operation: string;
  client: string;
  spec: CaseSpec;
  /** 산출 저장소 안의 상대 경로. 내용 해시가 들어가 같은 케이스는 같은 경로다. */
  path: string;
  text: string;
  sha256: string;
  /** 근거가 된 녹화 순번. */
  seqs: number[];
}

export interface GenerateOutput {
  cases: CaseDraft[];
  skipped: { operation: string; reason: string }[];
  /** 클라이언트가 쓰지만 케이스를 못 만든 연산, 또는 녹화에 없는 클라이언트 경로. */
  gaps: { client: string; target: string; reason: string }[];
}

/** AI 생성기를 붙일 자리(D17). 결정적 생성기도 같은 모양이다. */
export interface CaseGenerator {
  name: string;
  version: string;
  generate(input: GenerateInput): GenerateOutput;
}

const slug = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");

const SECRET_PATTERNS: [string, RegExp][] = [
  ["개인 키", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["AWS 키", /\bAKIA[0-9A-Z]{16}\b/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./],
  ["결제 키", /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/],
  ["GitHub 토큰", /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ["Slack 토큰", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
];

/**
 * 기계 검사(D6 지표 속임 방지, D8 비밀값). 문제가 없으면 빈 배열이다.
 * - 검증 단계가 있고 상태를 단언한다. 녹화에 JSON 응답이 있었으면 형태도 단언한다.
 * - {{af:이름}}은 모두 새 값이거나 앞 단계가 받은 값이다.
 * - 쿠키·인증 머리글이 없고, 알려진 비밀값 형태가 없다.
 */
export function lintCase(spec: CaseSpec, text: string, recordedJson: boolean): string[] {
  const issues: string[] = [];
  const last = spec.steps.at(-1);
  if (!last) return ["단계가 없다"];
  if (!Number.isInteger(last.status) || last.status < 100) issues.push("검증 단계의 상태가 없다");
  if (recordedJson && !spec.expectShape) issues.push("녹화에 JSON 응답이 있는데 형태 단언이 없다");
  const known = new Set(Object.keys(spec.fresh));
  spec.steps.forEach((s, i) => {
    const used = JSON.stringify([s.path, s.query ?? [], s.body ?? null]).matchAll(/\{\{af:([A-Za-z0-9_]+)\}\}/g);
    for (const m of used) if (!known.has(m[1]!)) issues.push(`단계 ${i + 1}이 정의되지 않은 값 ${m[1]}을 쓴다`);
    for (const c of s.captures ?? []) known.add(c.name);
  });
  for (const h of Object.keys(spec.headers)) if (/^(cookie|authorization)$/i.test(h)) issues.push(`인증 머리글 ${h}이 있다`);
  for (const [name, re] of SECRET_PATTERNS) if (re.test(text)) issues.push(`비밀값 형태(${name})가 있다`);
  return issues;
}

export function renderCase(spec: CaseSpec, mapSha256: string): { path: string; text: string; sha256: string } {
  const text = [
    "// 공장 생성 파일(api-factory 블랙박스). 고치지 않는다. 바꿀 일이 있으면 새 케이스로 쌓는다(D8).",
    `// 연산: ${spec.operation} | 클라이언트: ${spec.client} | 생성기: trace-slice@${GENERATOR_VERSION} | 관측 지도: ${mapSha256.slice(0, 12)}`,
    `import { runCase } from "../../${RUNTIME_PATH}";`,
    "",
    `runCase(import.meta.url, ${canonicalJson(spec).trimEnd()});`,
    "",
  ].join("\n");
  const sha256 = createHash("sha256").update(text).digest("hex");
  return { path: `cases/${slug(spec.operation)}/${spec.client}-${sha256.slice(0, 8)}.test.ts`, text, sha256 };
}

export const traceSliceGenerator: CaseGenerator = {
  name: "trace-slice",
  version: GENERATOR_VERSION,
  generate(input) {
    const ix = indexTrace(input.entries, input.graphqlPaths);
    const observed = sortBy([...new Set(ix.items.filter((it) => !it.e.streaming).flatMap((it) => it.op.split("+")))], (x) => x);
    const usages = input.clients.map((c) => clientUsage(c, observed, input.graphqlPaths));
    const out: GenerateOutput = { cases: [], skipped: [], gaps: [] };
    for (const u of usages) {
      for (const t of u.scanned) {
        const hit = observed.some((op) => op.endsWith(` ${t}`)) || input.graphqlPaths.includes(t);
        if (!hit) out.gaps.push({ client: u.client.name, target: t, reason: "클라이언트 소스에 있지만 녹화에 없다" });
      }
    }
    for (const op of sortBy([...new Set(input.operations)], (x) => x)) {
      const users = usages.filter((u) => u.operations.has(op));
      if (!users.length) {
        out.skipped.push({ operation: op, reason: "이 연산을 쓰는 클라이언트가 없다" });
        continue;
      }
      const r = bestFlow(ix, op, input.graphqlPaths);
      if (!r.ok) {
        out.skipped.push({ operation: op, reason: r.reason });
        for (const u of users) out.gaps.push({ client: u.client.name, target: op, reason: r.reason });
        continue;
      }
      for (const u of users) {
        const spec: CaseSpec = {
          id: `${op} [${u.client.name}]`,
          operation: op,
          client: u.client.name,
          headers: u.client.headers,
          fresh: r.flow.fresh,
          steps: r.flow.steps,
          ...(r.flow.expectShape ? { expectShape: r.flow.expectShape } : {}),
        };
        const rendered = renderCase(spec, input.mapSha256);
        const issues = lintCase(spec, rendered.text, r.flow.expectShape !== undefined);
        if (issues.length) {
          out.skipped.push({ operation: op, reason: `[${u.client.name}] 기계 검사 실패: ${issues.join("; ")}` });
          continue;
        }
        out.cases.push({ operation: op, client: u.client.name, spec, ...rendered, seqs: r.flow.seqs });
      }
    }
    return out;
  },
};

// ── 산출 저장소(D3·D18) ───────────────────────────────

const OUT_GIT = ["-c", "core.autocrlf=false", "-c", "user.name=api-factory", "-c", "user.email=api-factory@localhost.invalid", "-c", "commit.gpgsign=false"];
const outGit = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...OUT_GIT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** 산출 저장소를 준비한다. 없으면 만들고 Git을 시작한다. 런타임은 공장 버전으로 맞춘다. */
export function prepareOutputs(dir: string): void {
  mkdirSync(join(dir, "_factory"), { recursive: true });
  if (!existsSync(join(dir, ".git"))) outGit(dir, "init", "-q", "-b", "main");
  const pkg = join(dir, "package.json");
  if (!existsSync(pkg)) writeFileSync(pkg, canonicalJson({ name: "api-factory-outputs", private: true, type: "module" }));
  const runtime = readFileSync(RUNTIME_SOURCE, "utf8").replaceAll("\r\n", "\n");
  const target = join(dir, RUNTIME_PATH);
  if (!existsSync(target) || readFileSync(target, "utf8") !== runtime) writeFileSync(target, runtime);
}

/** 케이스 파일을 쓴다. 같은 경로(같은 내용)는 이미 있으므로 건너뛴다. 지우지 않는다(D8). */
export function writeCases(dir: string, drafts: readonly CaseDraft[]): { written: string[]; existing: string[] } {
  const written: string[] = [];
  const existing: string[] = [];
  for (const d of drafts) {
    const full = join(dir, d.path);
    if (existsSync(full)) {
      if (readFileSync(full, "utf8") !== d.text) throw new Error(`내용 해시가 같은데 내용이 다르다: ${d.path}`);
      existing.push(d.path);
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, d.text);
    written.push(d.path);
  }
  return { written, existing };
}

/** 바뀐 것이 있으면 산출 저장소에 커밋하고 커밋 id를 돌려준다. 공장이 소유하는 저장소다(D3). */
export function commitOutputs(dir: string, message: string): string | undefined {
  outGit(dir, "add", "-A");
  if (!outGit(dir, "status", "--porcelain")) return undefined;
  outGit(dir, "commit", "-q", "-m", message);
  return outGit(dir, "rev-parse", "HEAD");
}

export function fileSha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** 케이스 경로에서 클라이언트 이름을 읽는다(cases/<연산>/<클라이언트>-<해시>.test.ts). */
export function clientOfPath(path: string): string | undefined {
  return /^cases\/[^/]+\/([a-z][a-z0-9-]*)-[0-9a-f]{8}\.test\.ts$/.exec(path)?.[1];
}
