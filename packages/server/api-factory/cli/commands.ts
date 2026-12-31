// 공장 CLI의 명령 본체. 원본 설명: docs/design/runtime-observation.md 8절
// main.ts는 인자만 읽고 여기를 부른다. 대상 저장소는 읽기만 한다(D3).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { graphqlAdapter } from "../adapter-graphql/index.ts";
import { openapiAdapter } from "../adapter-openapi/index.ts";
import { analyze, canonicalJson, resolveCommit, type Adapter, type ImpactReport, type Trigger } from "../core/index.ts";
import {
  clientOfPath,
  commitOutputs,
  GENERATOR_VERSION,
  prepareOutputs,
  traceSliceGenerator,
  writeCases,
  type ClientProfile,
  type GenerateOutput,
} from "../generator/index.ts";
import {
  buildObservationMap,
  mapSha256,
  observationAdapter,
  parseObservations,
  type ObservationMap,
} from "../observer-node/index.ts";
import { RecordStore } from "../records/index.ts";
import { loadProfile, runCases, runObserved, type RunProfile } from "../runner/index.ts";

export interface DbTarget {
  /** 기록 DB 파일 경로. */
  db: string;
  targetId: string;
  /** 처음 등록할 때의 이름. 비우면 id와 같다. */
  targetName?: string;
}

export function readMap(path: string): ObservationMap {
  const m = JSON.parse(readFileSync(path, "utf8")) as ObservationMap;
  if (m.formatVersion !== 1 || !Array.isArray(m.operations)) throw new Error(`관측 지도가 아니다: ${path}`);
  return m;
}

function withStore<T>(t: DbTarget, fn: (s: RecordStore) => T): T {
  const store = RecordStore.open(t.db);
  try {
    // 이름을 주지 않으면 기존 대상을 그대로 쓴다. 처음 보는 대상이면 id를 이름으로 등록한다.
    if (t.targetName !== undefined || !store.getTarget(t.targetId)) store.ensureTarget({ id: t.targetId, name: t.targetName ?? t.targetId });
    return fn(store);
  } finally {
    store.close();
  }
}

function registerMap(store: RecordStore, targetId: string, m: ObservationMap): string {
  return store.recordObservation({
    targetId,
    ...(m.rev === undefined ? {} : { rev: m.rev }),
    mapSha256: mapSha256(m),
    observer: m.observer,
    operations: m.operations.length,
    requests: m.requests,
  });
}

export interface AnalyzeOptions {
  repo: string;
  base: string;
  head: string;
  /** 관측 지도 경로. 여러 개면 각각 어댑터가 된다. */
  observed?: readonly string[];
  trigger?: Trigger;
  record?: DbTarget;
  /** false면 실행 기록을 마감하지 않는다(generate가 이어서 쓴다). 기본 true. */
  finish?: boolean;
}

export interface AnalyzeResult {
  report: ImpactReport;
  /** 결정적 JSON. 같은 입력이면 바이트 단위로 같다. */
  json: string;
  reportSha256: string;
  runId?: string;
  observationIds: string[];
}

/** 명세 어댑터(GraphQL·OpenAPI)와 관측 어댑터로 영향 보고서를 낸다. record가 있으면 실행 기록과 쓴 관측을 남긴다. */
export function runAnalyze(o: AnalyzeOptions): AnalyzeResult {
  const maps = (o.observed ?? []).map(readMap);
  const adapters: Adapter[] = [
    graphqlAdapter(),
    openapiAdapter(),
    ...maps.map((m, i) => observationAdapter(m, maps.length > 1 ? `observed-${i + 1}` : "observed")),
  ];
  const report = analyze({ repo: o.repo, base: o.base, head: o.head, ...(o.trigger ? { trigger: o.trigger } : {}) }, adapters);
  const json = canonicalJson(report);
  const reportSha256 = createHash("sha256").update(json).digest("hex");
  if (!o.record) return { report, json, reportSha256, observationIds: [] };

  const targetId = o.record.targetId;
  return withStore(o.record, (store) => {
    const observationIds = maps.map((m) => registerMap(store, targetId, m));
    const runId = store.startRun({
      targetId,
      base: report.input.base,
      head: report.input.head,
      trigger: o.trigger ?? { kind: "manual" },
      engineVersion: report.engine.version,
      contractVersion: report.contractVersion,
      reportSha256,
      observationIds,
    });
    // analyze만 할 때는 바로 마감한다. generate는 생성·실행 뒤에 마감한다.
    if (o.finish !== false) store.finishRun(runId);
    return { report, json, reportSha256, runId, observationIds };
  });
}

export interface MapOptions {
  /** 녹화기가 남긴 observations.jsonl */
  observations: string;
  out: string;
  graphqlPaths?: readonly string[];
  rev?: string;
  record?: DbTarget;
}

export interface MapResult {
  map: ObservationMap;
  mapSha256: string;
  observationId?: string;
}

/** 녹화 결과(JSONL)로 지도를 만들어 저장한다. record가 있으면 관측으로 등록한다. */
export function runMap(o: MapOptions): MapResult {
  const map = buildObservationMap(parseObservations(readFileSync(o.observations, "utf8")), {
    graphqlPaths: o.graphqlPaths ?? [],
    ...(o.rev === undefined ? {} : { rev: o.rev }),
  });
  writeFileSync(o.out, canonicalJson(map));
  const sha = mapSha256(map);
  if (!o.record) return { map, mapSha256: sha };
  const targetId = o.record.targetId;
  return { map, mapSha256: sha, observationId: withStore(o.record, (s) => registerMap(s, targetId, map)) };
}

export interface ObserveOptions {
  repo: string;
  rev: string;
  profile: string;
  out: string;
  /** 대상 id는 비우면 프로필 이름이다. */
  db?: string;
  targetId?: string;
}

export interface ObserveResult {
  exitCode: number;
  rev: string;
  observations: string;
  /** E2E가 성공했을 때만 만든다. 실패한 실행의 부분 지도는 연산이 빠져 있어 근거로 쓰지 않는다. */
  map?: MapResult & { path: string };
}

/** 대상 커밋을 격리 실행하고 E2E 녹화로 지도를 만든다(D2·D15). Docker가 필요하다. */
export async function runObserve(o: ObserveOptions, run: typeof runObserved = runObserved): Promise<ObserveResult> {
  const profile: RunProfile = loadProfile(o.profile);
  const rev = resolveCommit(o.repo, o.rev);
  mkdirSync(o.out, { recursive: true });
  const r = await run(o.repo, rev, profile, o.out);
  if (r.exitCode !== 0) return { exitCode: r.exitCode, rev, observations: r.observations };
  const path = join(o.out, "map.json");
  const map = runMap({
    observations: r.observations,
    out: path,
    graphqlPaths: profile.bodyPaths,
    rev,
    ...(o.db ? { record: { db: o.db, targetId: o.targetId ?? profile.name, targetName: profile.name } } : {}),
  });
  return { exitCode: 0, rev, observations: r.observations, map: { ...map, path } };
}

// ── 블랙박스 생성(REQ-0005) ───────────────────────────

export const DEFAULT_CLIENTS: ClientProfile[] = [{ name: "web", headers: { accept: "application/json" }, usage: { kind: "observed" } }];

export interface GenerateOptions {
  repo: string;
  base: string;
  head: string;
  /** observe의 출력 폴더(observations.jsonl, map.json). 녹화는 recordExchange로 만든 것이어야 한다. */
  runDir: string;
  profile: string;
  /** 산출 저장소(D18). */
  outputs: string;
  /** impacted: 영향 연산만, all: 관측 연산 전부(대상에 처음 붙일 때의 기준 케이스). */
  scope: "impacted" | "all";
  trigger?: Trigger;
  record: DbTarget;
  /** 있으면 생성한 케이스를 head 커밋의 격리 환경에서 실행하고 결과를 기록한다. */
  executeOut?: string;
}

export interface CaseRow {
  path: string;
  operation: string;
  client: string;
  caseId: string;
  isNew: boolean;
  result?: "pass" | "fail" | "error";
  detail?: string;
}

export interface GenerateResult {
  runId: string;
  operations: number;
  generated: GenerateOutput;
  cases: CaseRow[];
  commit?: string;
  proposals: number;
  execution?: { exitCode: number; dir: string };
}

function profileClients(path: string): ClientProfile[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as { clients?: ClientProfile[] };
  return raw.clients?.length ? raw.clients : DEFAULT_CLIENTS;
}

function readResults(file: string): Map<string, { result: "pass" | "fail" | "error"; detail?: string }> {
  const out = new Map<string, { result: "pass" | "fail" | "error"; detail?: string }>();
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line) as { file: string; result: "pass" | "fail" | "error"; detail?: string };
    out.set(r.file, { result: r.result, ...(r.detail ? { detail: r.detail.slice(0, 2000) } : {}) });
  }
  return out;
}

/** 영향 분석 → 케이스 생성 → 산출 저장소 커밋 → 기록 DB → (선택) 격리 실행과 결과 기록. */
export async function runGenerate(o: GenerateOptions, exec: typeof runCases = runCases): Promise<GenerateResult> {
  const profile: RunProfile = loadProfile(o.profile);
  const clients = profileClients(o.profile);
  const mapPath = join(o.runDir, "map.json");
  const map = readMap(mapPath);
  const entries = parseObservations(readFileSync(join(o.runDir, "observations.jsonl"), "utf8"));
  if (!entries.some((e) => e.resBody !== undefined || e.cookieOut !== undefined)) {
    throw new Error("녹화에 주고받은 내용(본문·쿠키)이 없다. 프로필에 recordExchange를 켜고 다시 관측한다");
  }

  const analysis = runAnalyze({ repo: o.repo, base: o.base, head: o.head, observed: [mapPath], record: o.record, finish: false, ...(o.trigger ? { trigger: o.trigger } : {}) });
  const runId = analysis.runId!;
  const operations = o.scope === "all" ? map.operations.map((x) => x.id) : analysis.report.operations.map((x) => x.id);
  const generated = traceSliceGenerator.generate({ operations, entries, graphqlPaths: profile.bodyPaths, clients, mapSha256: mapSha256(map) });

  prepareOutputs(o.outputs);
  const { written } = writeCases(o.outputs, generated.cases);
  const isNew = new Set(written);
  const cases: CaseRow[] = [];
  let proposals = 0;
  withStore(o.record, (store) => {
    const known = new Map(store.listCases({ targetId: o.record.targetId }).map((c) => [c.filePath, c]));
    for (const d of generated.cases) {
      let id = known.get(d.path)?.id;
      if (!id) {
        id = store.recordCase({
          targetId: o.record.targetId,
          runId,
          operationId: d.operation,
          form: "blackbox",
          filePath: d.path,
          fileSha256: d.sha256,
          generatorVersion: `${traceSliceGenerator.name}@${GENERATOR_VERSION}`,
        });
        // 같은 연산·클라이언트의 예전 케이스는 대체를 제안만 한다. 판정은 사용자가 한다(D8).
        for (const old of store.listCases({ targetId: o.record.targetId, operationId: d.operation })) {
          if (old.id === id || clientOfPath(old.filePath) !== d.client || old.status === "retired" || old.status === "superseded") continue;
          if (store.listProposals({ caseId: old.id, state: "open" }).some((p) => p.replacementCaseId === id)) continue;
          store.propose({ caseId: old.id, kind: "supersede", replacementCaseId: id, reason: "같은 연산·클라이언트의 새 케이스가 생성됐다(근거 녹화가 바뀜)" });
          proposals++;
        }
      }
      cases.push({ path: d.path, operation: d.operation, client: d.client, caseId: id, isNew: isNew.has(d.path) });
    }
  });
  const commit = commitOutputs(o.outputs, `generate: ${written.length} new cases (${analysis.report.input.base.slice(0, 8)}..${analysis.report.input.head.slice(0, 8)}, run ${runId})`);

  let execution: GenerateResult["execution"];
  if (o.executeOut && cases.length) {
    const r = await exec(o.repo, analysis.report.input.head, profile, o.outputs, cases.map((c) => c.path), o.executeOut);
    const results = readResults(join(o.executeOut, "case-results.jsonl"));
    withStore(o.record, (store) => {
      for (const c of cases) {
        const got = results.get(c.path) ?? { result: "error" as const, detail: `결과 줄이 없다(실행 종료 코드 ${r.exitCode})` };
        c.result = got.result;
        if (got.detail) c.detail = got.detail;
        store.recordExecution({ runId, caseId: c.caseId, result: got.result, ...(got.detail ? { detail: got.detail } : {}) });
      }
    });
    execution = { exitCode: r.exitCode, dir: o.executeOut };
  }
  withStore(o.record, (store) => store.finishRun(runId));
  return { runId, operations: operations.length, generated, cases, ...(commit ? { commit } : {}), proposals, ...(execution ? { execution } : {}) };
}
