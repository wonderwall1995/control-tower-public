import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { autoClassify, canTransition, RecordError, RecordStore, SCHEMA_VERSION, type CaseInput } from "./index.ts";
import { SCHEMA_V1 } from "./schema.ts";

const SHA = (c: string) => c.repeat(64);

function fixture() {
  let t = 0;
  let n = 0;
  const store = RecordStore.open(":memory:", {
    clock: () => new Date(Date.UTC(2026, 11, 3, 0, 0, t++)).toISOString(),
    newId: () => `id-${String(++n).padStart(3, "0")}`,
  });
  store.ensureTarget({ id: "s", name: "sample" });
  const runId = store.startRun({
    targetId: "s",
    base: "aaa",
    head: "bbb",
    trigger: { kind: "merge", prNumber: 12, title: "주문 생성 수정" },
    engineVersion: "0.1.0",
    contractVersion: "0.1",
  });
  const caseInput = (over: Partial<CaseInput> = {}): CaseInput => ({
    targetId: "s",
    runId,
    operationId: "graphql:Mutation.createOrder",
    form: "blackbox",
    filePath: "tests/createOrder.test.ts",
    fileSha256: SHA("a"),
    generatorVersion: "g1",
    ...over,
  });
  return { store, runId, caseInput };
}

describe("상태 전이 규칙", () => {
  it("공장은 판정 상태로 옮길 수 없다", () => {
    for (const to of ["pinned", "bug", "retired", "superseded"] as const) {
      assert.equal(canTransition("factory", "pending-review", to), false, to);
    }
    assert.equal(canTransition("factory", "generated", "passed"), true);
    assert.equal(canTransition("factory", "retired", "pending-review"), false);
  });
  it("사용자는 판정 대기에서만 고정·버그를 정하고, 끝 상태에서는 움직이지 않는다", () => {
    assert.equal(canTransition("user", "pending-review", "pinned"), true);
    assert.equal(canTransition("user", "passed", "pinned"), false);
    assert.equal(canTransition("user", "passed", "retired"), true);
    assert.equal(canTransition("user", "retired", "superseded"), false);
    assert.equal(canTransition("user", "generated", "passed"), false);
  });
  it("자동 분류", () => {
    assert.equal(autoClassify("generated", "pass"), "passed");
    assert.equal(autoClassify("generated", "error"), "pending-review");
    assert.equal(autoClassify("pinned", "fail"), "pending-review");
    assert.equal(autoClassify("pending-review", "pass"), "passed");
    assert.equal(autoClassify("passed", "pass"), undefined);
    assert.equal(autoClassify("retired", "fail"), undefined);
  });
});

describe("RecordStore", () => {
  it("생성·실행·판정 흐름과 이력을 남긴다", () => {
    const { store, runId, caseInput } = fixture();
    const id = store.recordCase(caseInput());
    assert.equal(store.getCase(id)?.status, "generated");
    assert.equal(store.recordExecution({ runId, caseId: id, result: "fail", detail: "expected 200, got 500" }), "pending-review");
    assert.throws(() => store.transition(id, "pinned", { actor: "user" }), RecordError, "사유 없는 판정 거부");
    assert.throws(() => store.transition(id, "pinned", { actor: "user", reason: "   " }), RecordError);
    assert.throws(() => store.transition(id, "bug", { actor: "factory", reason: "x" }), RecordError);
    store.transition(id, "pinned", { actor: "user", reason: "현재 동작이 의도임" });
    assert.deepEqual(
      store.history(id).map((e) => [e.from ?? null, e.to, e.actor]),
      [
        [null, "generated", "factory"],
        ["generated", "pending-review", "factory"],
        ["pending-review", "pinned", "user"],
      ],
    );
    assert.equal(store.history(id)[2]?.reason, "현재 동작이 의도임");

    const sum = store.runSummary(runId);
    assert.equal(sum.run.trigger.prNumber, 12);
    assert.deepEqual(sum.generated.map((c) => c.id), [id]);
    assert.deepEqual(sum.executions.map((e) => e.result), ["fail"]);
    assert.equal(sum.pendingReview, 0);
    store.close();
  });

  it("끝 상태 케이스는 실행 결과만 남기고 상태는 그대로다", () => {
    const { store, runId, caseInput } = fixture();
    const id = store.recordCase(caseInput());
    store.transition(id, "retired", { actor: "user", reason: "API 제거" });
    assert.equal(store.recordExecution({ runId, caseId: id, result: "fail" }), "retired");
    assert.equal(store.runSummary(runId).executions.length, 1);
    assert.equal(store.history(id).length, 2);
  });

  it("제안은 상태를 바꾸지 않고, 사용자 결정으로 닫힌다", () => {
    const { store, caseInput } = fixture();
    const oldId = store.recordCase(caseInput());
    const newId = store.recordCase(caseInput({ filePath: "tests/createOrder.v2.test.ts", fileSha256: SHA("b") }));
    const p1 = store.propose({ caseId: oldId, kind: "supersede", replacementCaseId: newId, reason: "같은 연산의 새 케이스" });
    const p2 = store.propose({ caseId: newId, kind: "retire", reason: "중복 의심" });
    assert.equal(store.getCase(oldId)?.status, "generated");

    assert.throws(() => store.transition(oldId, "superseded", { actor: "user", reason: "r" }), RecordError, "대체 케이스 누락");
    assert.throws(() => store.transition(oldId, "superseded", { actor: "user", reason: "r", replacementCaseId: oldId }), RecordError);
    store.transition(oldId, "superseded", { actor: "user", reason: "v2로 대체", replacementCaseId: newId });
    store.rejectProposal(p2, "중복 아님");

    const ps = store.listProposals();
    assert.deepEqual(
      ps.map((p) => [p.seq, p.state, p.decisionReason]),
      [
        [p1, "accepted", "v2로 대체"],
        [p2, "rejected", "중복 아님"],
      ],
    );
    assert.equal(store.getCase(oldId)?.supersededBy, newId);
    assert.throws(() => store.rejectProposal(p2, "다시"), RecordError);
    assert.throws(() => store.propose({ caseId: oldId, kind: "retire", reason: "x" }), RecordError, "끝 상태에는 제안 불가");
  });

  it("삭제는 흔적 한 줄을 남기고, 흔적은 따로 지운다", () => {
    const { store, runId, caseInput } = fixture();
    const id = store.recordCase(caseInput());
    store.recordExecution({ runId, caseId: id, result: "pass" });
    assert.throws(() => store.deleteCase(id, ""), RecordError);
    const seq = store.deleteCase(id, "잘못된 대상으로 생성");
    assert.equal(store.getCase(id), undefined);
    assert.equal(store.history(id).length, 0);
    assert.equal(store.runSummary(runId).executions.length, 0);
    const [t] = store.listTombstones("s");
    assert.equal(t?.caseId, id);
    assert.equal(t?.lastStatus, "passed");
    assert.equal(t?.reason, "잘못된 대상으로 생성");
    assert.equal(t?.filePath, "tests/createOrder.test.ts");
    store.purgeTombstone(seq);
    assert.equal(store.listTombstones().length, 0);
    assert.throws(() => store.purgeTombstone(seq), RecordError);
  });

  it("대체 대상으로 가리켜지는 케이스는 지울 수 없다", () => {
    const { store, caseInput } = fixture();
    const a = store.recordCase(caseInput());
    const b = store.recordCase(caseInput({ filePath: "tests/b.test.ts" }));
    store.transition(a, "superseded", { actor: "user", reason: "b로", replacementCaseId: b });
    assert.throws(() => store.deleteCase(b, "정리"), RecordError);
    store.deleteCase(a, "정리");
    store.deleteCase(b, "정리");
    assert.equal(store.listTombstones().length, 2);
  });

  it("제안을 수락하면 고른 대체 케이스로 대체하고, 다른 대체 제안과 사용 중지 제안은 닫는다", () => {
    const { store, runId, caseInput } = fixture();
    const a = store.recordCase(caseInput());
    const b = store.recordCase(caseInput({ filePath: "tests/b.test.ts" }));
    const c = store.recordCase(caseInput({ filePath: "tests/c.test.ts" }));
    const pb = store.propose({ caseId: a, kind: "supersede", replacementCaseId: b, reason: "새 녹화" });
    const pc = store.propose({ caseId: a, kind: "supersede", replacementCaseId: c, reason: "새 녹화" });
    const pr = store.propose({ caseId: a, kind: "retire", reason: "연산 삭제" });
    assert.equal(store.listProposals({ targetId: "s", state: "open" }).length, 3);
    assert.equal(store.acceptProposal(pc, "최신으로"), "superseded");
    assert.equal(store.getCase(a)?.supersededBy, c);
    assert.equal(store.getProposal(pc)?.state, "accepted");
    assert.equal(store.getProposal(pb)?.state, "rejected");
    assert.match(store.getProposal(pb)?.decisionReason ?? "", /다른 대체 케이스/);
    assert.equal(store.getProposal(pr)?.state, "rejected");
    assert.throws(() => store.acceptProposal(pb, "다시"), RecordError);
    assert.equal(store.listProposals({ targetId: "other" }).length, 0);
    // 사용 중지 제안 수락
    const pd = store.propose({ caseId: b, kind: "retire", reason: "연산 삭제" });
    assert.equal(store.acceptProposal(pd, "확인"), "retired");
    assert.equal(store.getCase(b)?.status, "retired");
    // 케이스별 실행 조회
    store.recordExecution({ runId, caseId: c, result: "fail", detail: "상태 다름" });
    assert.deepEqual(store.listExecutions({ caseId: c }).map((e) => e.result), ["fail"]);
  });

  it("입력을 검사한다", () => {
    const { store, runId, caseInput } = fixture();
    for (const filePath of ["/abs/x.ts", "C:/x.ts", "../x.ts", "a/../../x.ts", ""]) {
      assert.throws(() => store.recordCase(caseInput({ filePath })), RecordError, filePath);
    }
    assert.throws(() => store.recordCase(caseInput({ fileSha256: "ABC" })), RecordError);
    assert.throws(() => store.recordCase(caseInput({ targetId: "other" })), RecordError);
    assert.equal(store.recordCase(caseInput({ filePath: "tests\\win.test.ts" })) !== "", true);
    assert.equal(store.listCases({ targetId: "s" })[0]?.filePath, "tests/win.test.ts");
    assert.throws(() => store.recordCase(caseInput({ filePath: "tests/win.test.ts" })), /UNIQUE/);
    assert.throws(() => store.ensureTarget({ id: "s", name: "renamed" }), RecordError);
    assert.throws(() => store.recordExecution({ runId, caseId: "nope", result: "pass" }), RecordError);
    assert.throws(() => store.transition("nope", "retired", { actor: "user", reason: "x" }), RecordError);
    assert.throws(() => store.deleteCase("nope", "x"), RecordError);
    assert.throws(
      () => store.transition(store.listCases()[0]!.id, "retired", { actor: "user", reason: "x".repeat(4001) }),
      RecordError,
    );
  });

  it("실패한 쓰기는 되돌린다", () => {
    const { store, caseInput } = fixture();
    const id = store.recordCase(caseInput());
    assert.throws(() => store.transition(id, "superseded", { actor: "user", reason: "r", replacementCaseId: "nope" }));
    assert.equal(store.getCase(id)?.status, "generated");
    assert.equal(store.history(id).length, 1);
  });

  it("목록 조회와 실행 마감", () => {
    const { store, runId, caseInput } = fixture();
    const a = store.recordCase(caseInput());
    store.recordCase(caseInput({ filePath: "tests/q.test.ts", operationId: "graphql:Query.orders" }));
    store.recordExecution({ runId, caseId: a, result: "error" });
    assert.deepEqual(store.listCases({ status: "pending-review" }).map((c) => c.id), [a]);
    assert.equal(store.listCases({ operationId: "graphql:Query.orders" }).length, 1);
    assert.equal(store.runSummary(runId).pendingReview, 1);
    store.finishRun(runId);
    assert.ok(store.getRun(runId)?.finishedAt);
    assert.throws(() => store.finishRun(runId), RecordError);
    assert.equal(store.listRuns("s").length, 1);
  });
});

describe("파일 DB와 스키마 버전", () => {
  it("다시 열어도 기록이 남고, 더 새로운 스키마는 거부한다", () => {
    const dir = mkdtempSync(join(tmpdir(), "records-"));
    const path = join(dir, "records.sqlite");
    try {
      const s1 = RecordStore.open(path);
      assert.equal(s1.schemaVersion, SCHEMA_VERSION);
      s1.ensureTarget({ id: "s", name: "sample" });
      s1.close();

      const s2 = RecordStore.open(path);
      assert.equal(s2.ensureTarget({ id: "s", name: "sample" }).name, "sample");
      s2.close();

      const raw = new DatabaseSync(path);
      raw.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`);
      raw.close();
      assert.throws(() => RecordStore.open(path), RecordError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("실행 관측 (스키마 v2)", () => {
  const obs = { targetId: "s", rev: "c".repeat(40), mapSha256: SHA("d"), observer: "node-v8@0.1.0", operations: 28, requests: 980 };

  it("관측을 등록하고 실행에 연결한다. 같은 지도는 다시 등록해도 같은 id다", () => {
    const { store } = fixture();
    const o1 = store.recordObservation(obs);
    assert.equal(store.recordObservation(obs), o1);
    assert.equal(store.recordObservation({ ...obs, rev: undefined } as never), o1);
    const runId = store.startRun({
      targetId: "s",
      base: "b1",
      head: "h1",
      trigger: { kind: "manual" },
      engineVersion: "0.1.0",
      contractVersion: "0.2",
      observationIds: [o1, o1],
    });
    assert.deepEqual(store.getRun(runId)!.observationIds, [o1]);
    assert.deepEqual(store.runsUsingObservation(o1), [runId]);
    assert.equal(store.runSummary(runId).run.observationIds.length, 1);
    assert.deepEqual(
      store.listObservations("s").map((o) => [o.id, o.rev, o.operations]),
      [[o1, obs.rev, 28]],
    );
  });

  it("리비전을 모르던 지도는 나중에 채우고, 다른 리비전과는 충돌로 본다", () => {
    const { store } = fixture();
    const { rev: _r, ...noRev } = obs;
    const o1 = store.recordObservation(noRev);
    assert.equal(store.getObservation(o1)!.rev, undefined);
    assert.equal(store.recordObservation(obs), o1);
    assert.equal(store.getObservation(o1)!.rev, obs.rev);
    assert.throws(() => store.recordObservation({ ...obs, rev: "e".repeat(40) }), RecordError);
  });

  it("입력을 검사하고, 다른 대상의 관측이나 없는 관측은 실행에 붙이지 않는다", () => {
    const { store } = fixture();
    assert.throws(() => store.recordObservation({ ...obs, mapSha256: "x" }), RecordError);
    assert.throws(() => store.recordObservation({ ...obs, operations: -1 }), RecordError);
    assert.throws(() => store.recordObservation({ ...obs, targetId: "nope" }), RecordError);
    store.ensureTarget({ id: "t2", name: "other" });
    const other = store.recordObservation({ ...obs, targetId: "t2" });
    const run = { targetId: "s", base: "b", head: "h", trigger: { kind: "manual" as const }, engineVersion: "0.1.0", contractVersion: "0.2" };
    const before = store.listRuns("s").length;
    assert.throws(() => store.startRun({ ...run, observationIds: [other] }), RecordError);
    assert.throws(() => store.startRun({ ...run, observationIds: ["missing"] }), RecordError);
    assert.equal(store.listRuns("s").length, before);
  });

  it("v1 DB를 열면 자료를 보존한 채 v2로 올린다", () => {
    const dir = mkdtempSync(join(tmpdir(), "records-v1-"));
    try {
      const path = join(dir, "r.db");
      const raw = new DatabaseSync(path);
      raw.exec(SCHEMA_V1);
      raw.exec("PRAGMA user_version=1");
      raw.exec("INSERT INTO targets(id, name, created_at) VALUES ('s', 'sample', '2026-12-03T00:00:00.000Z')");
      raw.close();
      const s = RecordStore.open(path);
      try {
        assert.equal(s.schemaVersion, SCHEMA_VERSION);
        assert.equal(s.ensureTarget({ id: "s", name: "sample" }).createdAt, "2026-12-03T00:00:00.000Z");
        assert.ok(s.recordObservation(obs));
      } finally {
        s.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
