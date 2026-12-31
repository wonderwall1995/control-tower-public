import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { RecordStore } from "../records/index.ts";

import { main } from "./main.ts";

let dir = "";
let db = "";
const ids: Record<string, string> = {};

/** main을 부르고 표준 출력을 받는다. */
async function run(...argv: string[]): Promise<string> {
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((c: string | Uint8Array) => (chunks.push(String(c)), true)) as typeof process.stdout.write;
  try {
    assert.equal(await main([...argv, "--db", db, "--target", "t"]), 0);
  } finally {
    process.stdout.write = orig;
  }
  return chunks.join("");
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), "factory-review-"));
  db = join(dir, "records.db");
  let n = 0;
  const s = RecordStore.open(db, { newId: () => `case-${String(++n).padStart(4, "0")}-xxxx` });
  s.ensureTarget({ id: "t", name: "target" });
  const run1 = s.startRun({ targetId: "t", base: "a".repeat(40), head: "b".repeat(40), trigger: { kind: "manual" }, engineVersion: "0", contractVersion: "0" });
  const input = (filePath: string) => ({ targetId: "t", runId: run1, operationId: "http:GET /x", form: "blackbox" as const, filePath, fileSha256: "a".repeat(64), generatorVersion: "g" });
  // 회차마다 같은 연산의 케이스가 새로 쌓인 상황: old → mid → new
  ids["old"] = s.recordCase(input("cases/x/web-1.test.ts"));
  ids["mid"] = s.recordCase(input("cases/x/web-2.test.ts"));
  ids["new"] = s.recordCase(input("cases/x/web-3.test.ts"));
  ids["run"] = run1;
  s.recordExecution({ runId: run1, caseId: ids["old"]!, result: "error", detail: "준비 단계 실패" });
  s.recordExecution({ runId: run1, caseId: ids["new"]!, result: "pass" });
  s.propose({ caseId: ids["old"]!, kind: "supersede", replacementCaseId: ids["mid"]!, reason: "새 녹화" });
  s.propose({ caseId: ids["old"]!, kind: "supersede", replacementCaseId: ids["new"]!, reason: "새 녹화" });
  s.propose({ caseId: ids["mid"]!, kind: "supersede", replacementCaseId: ids["new"]!, reason: "새 녹화" });
  s.finishRun(run1);
  s.close();
});

after(() => rmSync(dir, { recursive: true, force: true }));

describe("기록 조회·판정 CLI", () => {
  it("상태·실행·케이스·제안을 조회한다", async () => {
    const st = await run("status");
    assert.match(st, /pending-review 1, passed 1, generated 1/);
    assert.match(st, /열린 제안: 3/);
    assert.match(await run("runs"), /실행 통과 1·실패 0·오류 1/);
    assert.match(await run("run", ids["run"]!.slice(0, 8)), /error  case-000\s+cases\/x\/web-1\.test\.ts\n\s+준비 단계 실패/);
    assert.equal((await run("cases", "--status", "pending-review")).trim().split("\n").length, 1);
    const c = await run("case", ids["old"]!.slice(0, 9));
    assert.match(c, /상태 이력:\n.*- → generated .*\n.*generated → pending-review/);
    assert.match(c, /#1 supersede → case-000/);
    // [최신]은 대체 케이스가 다시 대체될 예정이 아닐 때만
    const p = JSON.parse(await run("proposals", "--json")) as { seq: number; current: boolean }[];
    assert.deepEqual(p.map((x) => [x.seq, x.current]), [[1, false], [2, true], [3, true]]);
  });

  it("최신 제안을 한꺼번에 수락하면 남은 다른 제안은 닫히고, 판정은 사용자 전이 규칙을 따른다", async () => {
    const d = JSON.parse(await run("accept", "--current", "--reason", "최신으로", "--json")) as { seq: number; outcome: string }[];
    assert.deepEqual(d.map((x) => [x.seq, x.outcome]), [[2, "accepted"], [3, "accepted"]]);
    const all = JSON.parse(await run("proposals", "--state", "all", "--json")) as { seq: number; state: string }[];
    assert.deepEqual(all.map((x) => [x.seq, x.state]), [[1, "rejected"], [2, "accepted"], [3, "accepted"]]);
    assert.match(await run("status"), /열린 제안: 0/);
    // 닫힌 제안은 다시 판정하지 않는다
    assert.match(await run("reject", "#1", "--reason", "x"), /#1  skipped .*이미 rejected/);
    // passed는 고정할 수 없다(판정 대기에서만)
    await assert.rejects(main(["judge", ids["new"]!, "--to", "pinned", "--reason", "x", "--db", db, "--target", "t"]), /passed → pinned/);
    assert.match(await run("judge", ids["new"]!.slice(0, 9), "--to", "retired", "--reason", "연산 없어짐"), /→ retired/);
  });

  it("인자를 검사한다", async () => {
    const m = (...a: string[]) => main([...a, "--db", db, "--target", "t"]);
    await assert.rejects(m("accept", "1"), /--reason/);
    await assert.rejects(m("accept", "--reason", "x"), /--current/);
    await assert.rejects(m("accept", "abc", "--reason", "x"), /제안 번호/);
    await assert.rejects(m("case"), /케이스 id 하나/);
    await assert.rejects(m("case", "case"), /6자 이상/);
    await assert.rejects(m("proposals", "--state", "x"), /--state/);
    await assert.rejects(m("cases", "--status", "x"), /알 수 없는 상태/);
    await assert.rejects(main(["status", "--db", db, "--target", "nope"]), /대상이 없다/);
    await assert.rejects(m("judge", ids["mid"]!, "--to", "superseded", "--reason", "x"), /--replacement/);
  });
});
