// 공장 CLI 진입점. 사용: node packages/cli/src/main.ts <명령> [옵션] (pnpm factory <명령> ...)
// 보고서·지도는 표준 출력이나 파일로, 진행·요약은 표준 오류로 낸다.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { Trigger } from "../core/index.ts";
import { loadProfile } from "../runner/index.ts";

import { runAnalyze, runGenerate, runMap, runObserve, type DbTarget } from "./commands.ts";
import { formatCase, formatCases, formatDecisions, formatProposals, formatRun, formatRuns, formatStatus } from "./format.ts";
import {
  acceptProposals,
  caseView,
  judgeCase,
  parseStatus,
  proposalsView,
  rejectProposals,
  runsView,
  statusView,
  withExistingStore,
} from "./review.ts";

const USAGE = `사용: factory <명령> [옵션]

  analyze --repo <저장소> --base <리비전> --head <리비전>
          [--observed <map.json>]... [--out <report.json>]
          [--trigger merge|push|manual] [--pr <번호>] [--title <제목>]
          [--db <기록 DB> --target <대상 id> [--target-name <이름>]]
      영향 보고서(결정적 JSON)를 낸다. --db가 있으면 실행 기록과 쓴 관측을 남긴다.

  map     --observations <observations.jsonl> --out <map.json>
          [--rev <커밋>] [--graphql-path <경로>]... [--profile <프로필>]
          [--db <기록 DB> --target <대상 id> [--target-name <이름>]]
      녹화 결과로 관측 지도를 만든다. --profile이 있으면 그 bodyPaths를 GraphQL 경로로 쓴다.

  observe --repo <저장소> --rev <리비전> --profile <프로필> --out <폴더>
          [--db <기록 DB> [--target <대상 id>]]
      격리 실행과 E2E 녹화로 지도를 만든다(Docker 필요). E2E가 실패하면 지도를 만들지 않는다.

  generate --repo <저장소> --base <리비전> --head <리비전> --run-dir <observe 출력 폴더>
          --profile <프로필> --db <기록 DB> --target <대상 id> [--target-name <이름>]
          [--outputs <산출 저장소>] [--scope impacted|all] [--execute [--exec-out <폴더>]]
          [--trigger merge|push|manual] [--pr <번호>] [--title <제목>]
      영향 연산(또는 관측 연산 전부)의 블랙박스 케이스를 클라이언트(Web·Mobile)별로 만들어 산출 저장소에 쌓고
      기록 DB에 남긴다. --execute면 head 커밋을 격리 실행해 케이스를 돌리고 결과를 기록한다(Docker 필요).
      산출 저장소 기본값은 .local/api-factory/outputs/<대상 id>다.

기록 조회 (모두 --db <기록 DB> --target <대상 id>, --json이면 JSON으로 낸다)
  status                             케이스 상태별 수, 열린 제안 수, 최근 실행
  runs                               실행 기록 목록(최근 것부터)
  run <실행 id>                      실행 한 건의 새 케이스와 실행 결과
  cases [--status <상태>] [--operation <연산 id>]
  case <케이스 id>                   상태 이력·실행 결과·제안 (id는 6자 이상 앞부분도 된다)
  proposals [--state open|accepted|rejected|all]   기본 open. [최신]은 대체 케이스가 지금도 유효하다는 표시

판정 (사용자만, D8. 모두 --reason <사유> 필요)
  accept <제안 번호>... [--current]  제안대로 대체·사용 중지한다. --current는 [최신] 표시된 열린 대체 제안 전부
  reject <제안 번호>...
  judge <케이스 id> --to pinned|bug|retired|superseded [--replacement <케이스 id>]
`;

const OPTIONS = {
  repo: { type: "string" },
  base: { type: "string" },
  head: { type: "string" },
  rev: { type: "string" },
  observed: { type: "string", multiple: true },
  observations: { type: "string" },
  out: { type: "string" },
  profile: { type: "string" },
  "graphql-path": { type: "string", multiple: true },
  trigger: { type: "string" },
  pr: { type: "string" },
  title: { type: "string" },
  db: { type: "string" },
  target: { type: "string" },
  "target-name": { type: "string" },
  "run-dir": { type: "string" },
  outputs: { type: "string" },
  scope: { type: "string" },
  execute: { type: "boolean" },
  "exec-out": { type: "string" },
  json: { type: "boolean" },
  status: { type: "string" },
  operation: { type: "string" },
  state: { type: "string" },
  reason: { type: "string" },
  to: { type: "string" },
  replacement: { type: "string" },
  current: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

class UsageError extends Error {}

function need(v: Values, ...keys: (keyof Values)[]): void {
  const missing = keys.filter((k) => v[k] === undefined);
  if (missing.length) throw new UsageError(`필요한 옵션: ${missing.map((k) => `--${String(k)}`).join(", ")}`);
}

function trigger(v: Values): Trigger | undefined {
  if (v.trigger === undefined) {
    if (v.pr !== undefined || v.title !== undefined) throw new UsageError("--pr·--title에는 --trigger가 필요하다");
    return undefined;
  }
  if (v.trigger !== "merge" && v.trigger !== "push" && v.trigger !== "manual") throw new UsageError(`잘못된 --trigger: ${v.trigger}`);
  const t: Trigger = { kind: v.trigger };
  if (v.pr !== undefined) {
    if (!/^[1-9]\d*$/.test(v.pr)) throw new UsageError(`잘못된 --pr: ${v.pr}`);
    t.prNumber = Number(v.pr);
  }
  if (v.title !== undefined) t.title = v.title;
  return t;
}

function record(v: Values): DbTarget | undefined {
  if (v.db === undefined) {
    if (v.target !== undefined || v["target-name"] !== undefined) throw new UsageError("--target에는 --db가 필요하다");
    return undefined;
  }
  need(v, "target");
  return { db: v.db, targetId: v.target!, ...(v["target-name"] === undefined ? {} : { targetName: v["target-name"] }) };
}

function emit(v: Values, data: unknown, text: string): number {
  process.stdout.write((v.json ? JSON.stringify(data, null, 2) : text) + "\n");
  return 0;
}

function seqs(rest: string[]): number[] {
  return rest.map((s) => {
    const n = s.replace(/^#/, "");
    if (!/^[1-9]\d*$/.test(n)) throw new UsageError(`잘못된 제안 번호: ${s}`);
    return Number(n);
  });
}

function positionalCount(rest: string[], n: number, what: string): void {
  if (rest.length !== n) throw new UsageError(n ? `${what} 하나가 필요하다` : `알 수 없는 인자: ${rest.join(" ")}`);
}

type Review = (v: Values, rest: string[]) => number;

const REVIEW: Record<string, Review> = {
  status: (v, rest) => {
    positionalCount(rest, 0, "");
    need(v, "db", "target");
    const s = withExistingStore(v.db!, v.target!, (st) => statusView(st, v.target!));
    return emit(v, s, formatStatus(s));
  },
  runs: (v, rest) => {
    positionalCount(rest, 0, "");
    need(v, "db", "target");
    const l = withExistingStore(v.db!, v.target!, (st) => runsView(st, v.target!));
    return emit(v, l, formatRuns(l));
  },
  run: (v, rest) => {
    positionalCount(rest, 1, "실행 id");
    need(v, "db", "target");
    return withExistingStore(v.db!, v.target!, (st) => {
      const id = rest[0]!;
      const run = st.listRuns(v.target!).filter((r) => r.id === id || (id.length >= 6 && r.id.startsWith(id)));
      if (run.length !== 1) throw new UsageError(run.length ? `실행 id가 여럿과 맞는다: ${id}` : `실행이 없다: ${id}`);
      const s = st.runSummary(run[0]!.id);
      const cases = new Map(st.listCases({ targetId: v.target! }).map((c) => [c.id, c]));
      return emit(v, s, formatRun(s, cases));
    });
  },
  cases: (v, rest) => {
    positionalCount(rest, 0, "");
    need(v, "db", "target");
    const l = withExistingStore(v.db!, v.target!, (st) =>
      st.listCases({
        targetId: v.target!,
        ...(v.status === undefined ? {} : { status: parseStatus(v.status) }),
        ...(v.operation === undefined ? {} : { operationId: v.operation }),
      }),
    );
    return emit(v, l, formatCases(l));
  },
  case: (v, rest) => {
    positionalCount(rest, 1, "케이스 id");
    need(v, "db", "target");
    const c = withExistingStore(v.db!, v.target!, (st) => caseView(st, rest[0]!, v.target!));
    return emit(v, c, formatCase(c));
  },
  proposals: (v, rest) => {
    positionalCount(rest, 0, "");
    need(v, "db", "target");
    const state = v.state ?? "open";
    if (state !== "open" && state !== "accepted" && state !== "rejected" && state !== "all") throw new UsageError(`잘못된 --state: ${state}`);
    const l = withExistingStore(v.db!, v.target!, (st) => proposalsView(st, v.target!, state === "all" ? undefined : state));
    return emit(v, l, formatProposals(l));
  },
  accept: (v, rest) => {
    need(v, "db", "target", "reason");
    if (!rest.length && !v.current) throw new UsageError("제안 번호나 --current가 필요하다");
    const d = withExistingStore(v.db!, v.target!, (st) => acceptProposals(st, v.target!, { seqs: seqs(rest), ...(v.current ? { current: true } : {}) }, v.reason!));
    return emit(v, d, formatDecisions(d));
  },
  reject: (v, rest) => {
    need(v, "db", "target", "reason");
    if (!rest.length) throw new UsageError("제안 번호가 필요하다");
    const d = withExistingStore(v.db!, v.target!, (st) => rejectProposals(st, v.target!, seqs(rest), v.reason!));
    return emit(v, d, formatDecisions(d));
  },
  judge: (v, rest) => {
    positionalCount(rest, 1, "케이스 id");
    need(v, "db", "target", "to", "reason");
    const c = withExistingStore(v.db!, v.target!, (st) => judgeCase(st, v.target!, rest[0]!, parseStatus(v.to!), v.reason!, v.replacement));
    return emit(v, c, `${c.id}  → ${c.status}${c.supersededBy ? ` (${c.supersededBy})` : ""}`);
  },
};

export async function main(argv: readonly string[]): Promise<number> {
  const { values: v, positionals } = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  const [command, ...rest] = positionals;
  if (v.help || command === undefined) {
    process.stdout.write(USAGE);
    return command === undefined && !v.help ? 2 : 0;
  }
  const review = REVIEW[command];
  if (review) return review(v, rest);
  if (rest.length) throw new UsageError(`알 수 없는 인자: ${rest.join(" ")}`);

  switch (command) {
    case "analyze": {
      need(v, "repo", "base", "head");
      const t = trigger(v);
      const rec = record(v);
      const r = runAnalyze({
        repo: v.repo!,
        base: v.base!,
        head: v.head!,
        observed: v.observed ?? [],
        ...(t ? { trigger: t } : {}),
        ...(rec ? { record: rec } : {}),
      });
      if (v.out) writeFileSync(v.out, r.json);
      else process.stdout.write(r.json);
      const s = r.report.summary;
      process.stderr.write(
        `연산 ${s.operations}개, 미해결 ${s.unresolved}개, 보고서 sha256 ${r.reportSha256}` +
          (r.runId ? `, 실행 기록 ${r.runId}(관측 ${r.observationIds.length}개)` : "") +
          "\n",
      );
      return 0;
    }
    case "map": {
      need(v, "observations", "out");
      const rec = record(v);
      const graphqlPaths = [...(v["graphql-path"] ?? []), ...(v.profile ? loadProfile(v.profile).bodyPaths : [])];
      const r = runMap({
        observations: v.observations!,
        out: v.out!,
        graphqlPaths,
        ...(v.rev === undefined ? {} : { rev: v.rev }),
        ...(rec ? { record: rec } : {}),
      });
      process.stderr.write(
        `연산 ${r.map.operations.length}개, 요청 ${r.map.requests}건, 지도 sha256 ${r.mapSha256}` +
          (r.observationId ? `, 관측 기록 ${r.observationId}` : "") +
          "\n",
      );
      return 0;
    }
    case "observe": {
      need(v, "repo", "rev", "profile", "out");
      if (v["target-name"] !== undefined) throw new UsageError("observe의 대상 이름은 프로필 이름이다");
      if (v.target !== undefined && v.db === undefined) throw new UsageError("--target에는 --db가 필요하다");
      const t0 = Date.now();
      const r = await runObserve({
        repo: v.repo!,
        rev: v.rev!,
        profile: v.profile!,
        out: v.out!,
        ...(v.db === undefined ? {} : { db: v.db }),
        ...(v.target === undefined ? {} : { targetId: v.target }),
      });
      const seconds = Math.round((Date.now() - t0) / 1000);
      process.stderr.write(
        r.map
          ? `E2E 성공(${seconds}초). 연산 ${r.map.map.operations.length}개, 지도 ${r.map.path}` +
              (r.map.observationId ? `, 관측 기록 ${r.map.observationId}` : "") +
              "\n"
          : `E2E 실패(종료 코드 ${r.exitCode}, ${seconds}초). 지도를 만들지 않았다. 녹화: ${r.observations}\n`,
      );
      return r.exitCode === 0 ? 0 : 1;
    }
    case "generate": {
      need(v, "repo", "base", "head", "run-dir", "profile", "db", "target");
      const scope = v.scope ?? "impacted";
      if (scope !== "impacted" && scope !== "all") throw new UsageError(`잘못된 --scope: ${scope}`);
      if (v["exec-out"] !== undefined && !v.execute) throw new UsageError("--exec-out에는 --execute가 필요하다");
      const t = trigger(v);
      const rec = record(v)!;
      const r = await runGenerate({
        repo: v.repo!,
        base: v.base!,
        head: v.head!,
        runDir: v["run-dir"]!,
        profile: v.profile!,
        outputs: v.outputs ?? join(".local", "api-factory", "outputs", rec.targetId),
        scope,
        record: rec,
        ...(t ? { trigger: t } : {}),
        ...(v.execute ? { executeOut: v["exec-out"] ?? join(".local", "api-factory", "runs", rec.targetId, `exec-${Date.now()}`) } : {}),
      });
      process.stdout.write(
        JSON.stringify(
          {
            runId: r.runId,
            operations: r.operations,
            cases: r.cases,
            skipped: r.generated.skipped,
            gaps: r.generated.gaps,
            commit: r.commit ?? null,
            proposals: r.proposals,
            execution: r.execution ?? null,
          },
          null,
          2,
        ) + "\n",
      );
      const count = (k: string) => r.cases.filter((c) => c.result === k).length;
      process.stderr.write(
        `연산 ${r.operations}개 → 케이스 ${r.cases.length}개(새 ${r.cases.filter((c) => c.isNew).length}), 건너뜀 ${r.generated.skipped.length}, 공백 ${r.generated.gaps.length}` +
          (r.execution ? `, 실행 결과 통과 ${count("pass")}·실패 ${count("fail")}·오류 ${count("error")}` : "") +
          `, 실행 기록 ${r.runId}\n`,
      );
      return 0;
    }
    default:
      throw new UsageError(`알 수 없는 명령: ${command}`);
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      const usage = e instanceof UsageError || (e instanceof TypeError && "code" in e && String(e.code).startsWith("ERR_PARSE_ARGS"));
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n${usage ? "\n" + USAGE : ""}`);
      process.exitCode = usage ? 2 : 1;
    },
  );
}
