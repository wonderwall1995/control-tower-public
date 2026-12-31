import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { RecordStore } from "../records/index.ts";

import { readMap, runAnalyze, runGenerate, runMap, runObserve } from "./commands.ts";
import { main } from "./main.ts";

let dir = "";
let repo = "";
let c1 = "";
let c2 = "";
const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
function put(path: string, body: string) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), body);
}
const line = (seq: number, path: string, files: string[], extra: object = {}) =>
  JSON.stringify({ seq, method: "GET", path, status: 200, files, ...extra });

before(() => {
  dir = mkdtempSync(join(tmpdir(), "factory-cli-"));
  repo = join(dir, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  put("src/a.ts", "export const a = 1\n");
  put("src/b.ts", "export const b = 1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "one");
  c1 = git("rev-parse", "HEAD");
  put("src/a.ts", "export const a = 2\n");
  git("add", "-A");
  git("commit", "-q", "-m", "two");
  c2 = git("rev-parse", "HEAD");
  writeFileSync(
    join(dir, "obs.jsonl"),
    [
      line(1, "/api/a", ["src/a.ts"]),
      line(2, "/api/b/123", ["src/b.ts"]),
      line(3, "/graphql", ["src/b.ts"], { method: "POST", body: JSON.stringify({ query: "{ listB { id } }" }) }),
    ].join("\n") + "\n",
  );
});

after(() => rmSync(dir, { recursive: true, force: true }));

describe("map", () => {
  it("녹화 결과로 지도를 만들고, 리비전과 GraphQL 경로를 반영한다", () => {
    const out = join(dir, "map.json");
    const r = runMap({ observations: join(dir, "obs.jsonl"), out, graphqlPaths: ["/graphql"], rev: c1 });
    assert.equal(r.map.rev, c1);
    assert.deepEqual(
      r.map.operations.map((o) => o.id),
      ["graphql:Query.listB", "http:GET /api/a", "http:GET /api/b/{id}"],
    );
    assert.deepEqual(readMap(out), r.map);
  });
});

describe("analyze", () => {
  it("관측 지도로 구현 변경을 연산과 잇고, 보고서는 결정적이다", () => {
    const map = join(dir, "map.json");
    runMap({ observations: join(dir, "obs.jsonl"), out: map, graphqlPaths: ["/graphql"], rev: c1 });
    const plain = runAnalyze({ repo, base: c1, head: c2 });
    assert.equal(plain.report.operations.length, 0);
    const a = runAnalyze({ repo, base: c1, head: c2, observed: [map] });
    assert.deepEqual(a.report.operations.map((o) => o.id), ["http:GET /api/a"]);
    assert.deepEqual(a.report.operations[0]!.evidence, [{ kind: "observed-execution", path: ["src/a.ts", "http:GET /api/a"] }]);
    assert.ok(a.report.engine.adapters.some((x) => x.name === "observed"));
    assert.equal(runAnalyze({ repo, base: c1, head: c2, observed: [map] }).json, a.json);
  });

  it("기록 DB에 실행과 쓴 관측을 남기고, 같은 지도는 같은 관측으로 본다", () => {
    const map = join(dir, "map.json");
    const db = join(dir, "records.db");
    runMap({ observations: join(dir, "obs.jsonl"), out: map, graphqlPaths: ["/graphql"], rev: c1 });
    const record = { db, targetId: "demo", targetName: "데모" };
    const r1 = runAnalyze({ repo, base: c1, head: c2, observed: [map], trigger: { kind: "merge", prNumber: 7 }, record });
    // 두 번째부터는 이름을 생략해도 기존 대상을 쓴다. 다른 이름은 거부한다
    const r2 = runAnalyze({ repo, base: "HEAD~1", head: "HEAD", observed: [map], record: { db, targetId: "demo" } });
    assert.throws(() => runAnalyze({ repo, base: c1, head: c2, record: { db, targetId: "demo", targetName: "다른 이름" } }), /이름/);
    assert.ok(r1.runId && r2.runId && r1.runId !== r2.runId);
    assert.deepEqual(r2.observationIds, r1.observationIds);
    const store = RecordStore.open(db);
    try {
      const run = store.getRun(r1.runId)!;
      assert.equal(run.base, c1);
      assert.equal(run.head, c2);
      assert.equal(run.reportSha256, r1.reportSha256);
      assert.deepEqual(run.trigger, { kind: "merge", prNumber: 7 });
      assert.ok(run.finishedAt);
      assert.equal(store.getRun(r2.runId)!.trigger.kind, "manual");
      const [obs] = store.listObservations("demo");
      assert.equal(obs!.rev, c1);
      assert.equal(obs!.operations, 3);
      assert.deepEqual(store.runsUsingObservation(obs!.id), [r1.runId, r2.runId]);
    } finally {
      store.close();
    }
  });
});

describe("observe", () => {
  function writeProfile() {
    const p = join(dir, "profile.json");
    writeFileSync(p, JSON.stringify({ name: "demo-target", bodyPaths: ["/graphql"] }));
    return p;
  }

  it("E2E가 성공하면 리비전을 커밋으로 바꿔 지도를 만들고 관측으로 등록한다", async () => {
    const out = join(dir, "run-ok");
    const db = join(dir, "observe.db");
    let seenRev = "";
    const r = await runObserve({ repo, rev: "HEAD", profile: writeProfile(), out, db }, async (_repo, rev, _p, o) => {
      seenRev = rev;
      writeFileSync(join(o, "observations.jsonl"), readFileSync(join(dir, "obs.jsonl")));
      return { exitCode: 0, observations: join(o, "observations.jsonl"), log: join(o, "compose.log") };
    });
    assert.equal(seenRev, c2);
    assert.equal(r.rev, c2);
    assert.equal(r.map!.map.rev, c2);
    assert.ok(existsSync(join(out, "map.json")));
    const store = RecordStore.open(db);
    try {
      assert.deepEqual(store.listObservations("demo-target").map((o) => o.id), [r.map!.observationId]);
    } finally {
      store.close();
    }
  });

  it("E2E가 실패하면 지도를 만들지 않는다", async () => {
    const out = join(dir, "run-fail");
    const r = await runObserve({ repo, rev: c1, profile: writeProfile(), out }, async (_repo, _rev, _p, o) => {
      writeFileSync(join(o, "observations.jsonl"), line(1, "/api/a", ["src/a.ts"]) + "\n");
      return { exitCode: 3, observations: join(o, "observations.jsonl"), log: join(o, "compose.log") };
    });
    assert.equal(r.exitCode, 3);
    assert.equal(r.map, undefined);
    assert.equal(existsSync(join(out, "map.json")), false);
  });
});

describe("인자", () => {
  it("필요한 옵션과 짝 옵션을 검사한다", async () => {
    await assert.rejects(main(["analyze", "--repo", "x"]), /--base, --head/);
    await assert.rejects(main(["analyze", "--repo", "x", "--base", "a", "--head", "b", "--db", "d"]), /--target/);
    await assert.rejects(main(["analyze", "--repo", "x", "--base", "a", "--head", "b", "--target", "t"]), /--db/);
    await assert.rejects(main(["analyze", "--repo", "x", "--base", "a", "--head", "b", "--pr", "3"]), /--trigger/);
    await assert.rejects(main(["analyze", "--repo", "x", "--base", "a", "--head", "b", "--trigger", "x"]), /--trigger/);
    await assert.rejects(main(["nope"]), /알 수 없는 명령/);
    await assert.rejects(main(["map", "--bogus"]));
  });

  it("analyze는 보고서를 파일로 쓴다", async () => {
    const out = join(dir, "report.json");
    assert.equal(await main(["analyze", "--repo", repo, "--base", c1, "--head", c2, "--out", out]), 0);
    assert.equal(JSON.parse(readFileSync(out, "utf8")).input.head, c2);
  });
});

describe("generate", () => {
  const j = (v: unknown) => JSON.stringify(v);
  const traceWith = (username: string) =>
    [
      { seq: 1, method: "POST", path: "/api/users", status: 201, files: ["src/a.ts"], body: j({ username, password: "1234" }), resBody: j({ user: { id: "u1AbCdEf9", username } }) },
      { seq: 2, method: "POST", path: "/api/login", status: 200, files: ["src/a.ts"], body: j({ username, password: "1234" }), resBody: j({ ok: true }), cookieOut: ["h1"] },
      { seq: 3, method: "GET", path: "/api/b/acc8Zq7Lm", status: 200, files: ["src/b.ts"], cookieIn: ["h1"], resBody: j({ id: "acc8Zq7Lm" }) },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n") + "\n";

  function setup(name: string, username: string) {
    const runDir = join(dir, name);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "observations.jsonl"), traceWith(username));
    runMap({ observations: join(runDir, "observations.jsonl"), out: join(runDir, "map.json"), rev: c2 });
    const profile = join(dir, "gen-profile.json");
    writeFileSync(profile, JSON.stringify({ name: "demo", bodyPaths: [], cases: { image: "node:24-alpine", baseUrl: "http://127.0.0.1:1" } }));
    return { runDir, profile };
  }

  it("영향 연산의 케이스를 만들어 산출 저장소·기록 DB에 남기고, 실행 결과로 자동 분류한다", async () => {
    const { runDir, profile } = setup("gen1", "홍길동");
    const db = join(dir, "gen.db");
    const outputs = join(dir, "outputs-demo");
    const record = { db, targetId: "demo" };
    let ran: string[] = [];
    const fakeExec = async (_r: string, rev: string, _p: unknown, _o: string, files: readonly string[], outDir: string) => {
      assert.equal(rev, c2);
      ran = [...files];
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "case-results.jsonl"), JSON.stringify({ file: files[0], result: "fail", detail: "상태 다름" }) + "\n");
      return { exitCode: 1, observations: "", log: "" };
    };
    // a.ts가 바뀐 머지: 관측에서 a.ts를 실행한 연산은 가입·로그인이다
    const r = await runGenerate({ repo, base: c1, head: c2, runDir, profile, outputs, scope: "impacted", record, executeOut: join(dir, "exec1") }, fakeExec as never);
    assert.deepEqual(r.cases.map((c) => [c.operation, c.client, c.isNew]), [
      ["http:POST /api/login", "web", true],
      ["http:POST /api/users", "web", true],
    ]);
    assert.deepEqual(ran, r.cases.map((c) => c.path));
    assert.ok(r.commit);
    const store = RecordStore.open(db);
    try {
      const statuses = r.cases.map((c) => store.getCase(c.caseId)!.status);
      // 결과가 fail이면 판정 대기, 결과 줄이 없으면 error로 기록해 역시 판정 대기다
      assert.deepEqual(statuses, ["pending-review", "pending-review"]);
      assert.match(store.runSummary(r.runId).executions[1]!.detail!, /결과 줄이 없다/);
      assert.ok(store.getRun(r.runId)!.finishedAt);
      assert.equal(store.listObservations("demo").length, 1);
    } finally {
      store.close();
    }

    // 같은 녹화로 다시: 새 케이스·제안 없음
    const again = await runGenerate({ repo, base: c1, head: c2, runDir, profile, outputs, scope: "impacted", record });
    assert.deepEqual(again.cases.map((c) => c.isNew), [false, false]);
    assert.equal(again.proposals, 0);
    assert.equal(again.commit, undefined);

    // 녹화가 바뀌면(다른 무작위 값) 새 케이스를 쌓고 예전 케이스의 대체를 제안만 한다
    const second = setup("gen2", "김철수");
    const changed = await runGenerate({ repo, base: c1, head: c2, runDir: second.runDir, profile, outputs, scope: "all", record });
    assert.equal(changed.cases.filter((c) => c.isNew).length, 3);
    assert.equal(changed.proposals, 2);
    const s2 = RecordStore.open(db);
    try {
      assert.equal(s2.listProposals({ state: "open" }).length, 2);
      assert.ok(r.cases.every((c) => s2.getCase(c.caseId)!.status === "pending-review"));
    } finally {
      s2.close();
    }
  });

  it("주고받은 내용이 없는 녹화는 거부한다", async () => {
    const runDir = join(dir, "gen-old");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "observations.jsonl"), readFileSync(join(dir, "obs.jsonl")));
    runMap({ observations: join(runDir, "observations.jsonl"), out: join(runDir, "map.json") });
    const profile = join(dir, "gen-profile.json");
    await assert.rejects(
      runGenerate({ repo, base: c1, head: c2, runDir, profile, outputs: join(dir, "o2"), scope: "all", record: { db: join(dir, "g2.db"), targetId: "demo" } }),
      /recordExchange/,
    );
  });
});
