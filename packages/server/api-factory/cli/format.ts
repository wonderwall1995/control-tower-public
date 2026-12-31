// 조회 결과를 사람이 읽는 줄로 바꾼다. 기계가 읽을 때는 --json을 쓴다.
import type { CaseRecord, RunSummary } from "../records/index.ts";

import type { CaseView, Decision, ProposalView, RunLine, StatusView } from "./review.ts";

const short = (id: string) => id.slice(0, 8);
const when = (iso: string) => iso.replace("T", " ").replace(/\.\d+Z$|Z$/, "Z");

function runText(l: RunLine): string {
  const r = l.run;
  const exec = l.results.pass + l.results.fail + l.results.error;
  return (
    `${short(r.id)}  ${when(r.startedAt)}  ${r.base.slice(0, 7)}..${r.head.slice(0, 7)}  ${r.trigger.kind}` +
    (r.trigger.prNumber ? ` #${r.trigger.prNumber}` : "") +
    `  새 케이스 ${l.generated}` +
    (exec ? `  실행 통과 ${l.results.pass}·실패 ${l.results.fail}·오류 ${l.results.error}` : "") +
    (r.finishedAt ? "" : "  (마감 안 됨)")
  );
}

function caseText(c: CaseRecord): string {
  return `${short(c.id)}  ${c.status.padEnd(14)}  ${c.operationId}  ${c.filePath}`;
}

export function formatStatus(v: StatusView): string {
  const order = ["pending-review", "passed", "pinned", "bug", "generated", "retired", "superseded"] as const;
  const counts = order.filter((s) => v.cases[s]).map((s) => `${s} ${v.cases[s]}`);
  return [
    `대상 ${v.target.id} (${v.target.name})`,
    `케이스: ${counts.join(", ") || "없음"}`,
    `열린 제안: ${v.openProposals}`,
    `최근 실행:`,
    ...(v.runs.length ? v.runs.map((l) => "  " + runText(l)) : ["  없음"]),
  ].join("\n");
}

export function formatRuns(lines: RunLine[]): string {
  return lines.length ? lines.map(runText).join("\n") : "실행 기록 없음";
}

export function formatRun(s: RunSummary, cases: Map<string, CaseRecord>): string {
  const out = [
    `실행 ${s.run.id}`,
    `  ${s.run.base} → ${s.run.head}, ${s.run.trigger.kind}${s.run.trigger.title ? ` "${s.run.trigger.title}"` : ""}`,
    `  시작 ${when(s.run.startedAt)}${s.run.finishedAt ? `, 마감 ${when(s.run.finishedAt)}` : ", 마감 안 됨"}, 관측 ${s.run.observationIds.length}개`,
    `  새 케이스 ${s.generated.length}, 대상 전체 판정 대기 ${s.pendingReview}`,
    `실행 결과 ${s.executions.length}건:`,
  ];
  for (const e of s.executions) {
    const c = cases.get(e.caseId);
    out.push(`  ${e.result.padEnd(5)}  ${short(e.caseId)}  ${c ? c.filePath : ""}${e.detail && e.result !== "pass" ? `\n         ${e.detail}` : ""}`);
  }
  return out.join("\n");
}

export function formatCases(cases: CaseRecord[]): string {
  return cases.length ? cases.map(caseText).join("\n") : "케이스 없음";
}

export function formatCase(v: CaseView): string {
  const c = v.case;
  const out = [
    `케이스 ${c.id}`,
    `  상태 ${c.status}${c.supersededBy ? ` → ${c.supersededBy}` : ""}`,
    `  연산 ${c.operationId}, ${c.form}, 생성기 ${c.generatorVersion}`,
    `  파일 ${c.filePath} (sha256 ${c.fileSha256.slice(0, 12)})`,
    `  실행 기록 ${c.runId}, 생성 ${when(c.createdAt)}`,
    `상태 이력:`,
    ...v.history.map((h) => `  ${when(h.at)}  ${h.from ?? "-"} → ${h.to}  ${h.actor}${h.reason ? `  ${h.reason}` : ""}`),
    `실행 결과:`,
    ...(v.executions.length ? v.executions.map((e) => `  ${when(e.at)}  ${e.result}  ${short(e.runId)}${e.detail ? `  ${e.detail}` : ""}`) : ["  없음"]),
    `제안:`,
    ...(v.proposals.length
      ? v.proposals.map((p) => `  #${p.seq} ${p.kind}${p.replacementCaseId ? ` → ${short(p.replacementCaseId)}` : ""}  ${p.state}${p.decisionReason ? `  ${p.decisionReason}` : ""}`)
      : ["  없음"]),
  ];
  return out.join("\n");
}

export function formatProposals(list: ProposalView[]): string {
  if (!list.length) return "제안 없음";
  return list
    .map((p) => {
      const head = `#${p.seq}  ${p.kind}  ${p.state}  ${p.case.operationId}`;
      const from = `    ${short(p.case.id)} ${p.case.status.padEnd(14)} ${p.case.filePath}`;
      const to = p.replacement
        ? `\n  → ${short(p.replacement.id)} ${p.replacement.status.padEnd(14)} ${p.replacement.filePath}${p.current ? "  [최신]" : ""}`
        : "";
      const why = `\n    사유: ${p.reason}${p.decisionReason ? ` / 판정: ${p.decisionReason}` : ""}`;
      return head + "\n" + from + to + why;
    })
    .join("\n");
}

export function formatDecisions(list: Decision[]): string {
  return list
    .map((d) => `#${d.seq}  ${d.outcome}  ${short(d.caseId)}${d.status ? ` → ${d.status}` : ""}${d.note ? `  (${d.note})` : ""}`)
    .join("\n");
}
