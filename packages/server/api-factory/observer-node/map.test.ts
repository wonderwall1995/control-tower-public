import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildObservationMap, mapSha256, normalizePath, observationAdapter, operationsOf, parseObservations, type ObservationEntry } from "./index.ts";

const e = (seq: number, method: string, path: string, files: string[], extra: Partial<ObservationEntry> = {}): ObservationEntry => ({
  seq,
  method,
  path,
  status: 200,
  files,
  ...extra,
});

describe("경로 정규화와 연산 식별", () => {
  it("id 부분만 {id}로 바꾼다", () => {
    assert.equal(normalizePath("/api/users/123"), "/api/users/{id}");
    assert.equal(normalizePath("/api/bankAccounts/t45AiwidW"), "/api/bankAccounts/{id}");
    assert.equal(normalizePath("/api/x/5b4a3c1e-1d2f-4a3b-9c8d-0123456789ab/likes"), "/api/x/{id}/likes");
    assert.equal(normalizePath("/api/notifications"), "/api/notifications");
    assert.equal(normalizePath("/api/checkAuth"), "/api/checkAuth");
    // 숫자 없는 shortid도 id다. 일반 단어 형태(camelCase·kebab·snake)는 그대로 둔다
    assert.equal(normalizePath("/api/comments/FqQDUpagp"), "/api/comments/{id}");
    assert.equal(normalizePath("/api/likes/wpoTg_TSs"), "/api/likes/{id}");
    assert.equal(normalizePath("/api/bankAccounts/of-user/DDGTXxuXM"), "/api/bankAccounts/of-user/{id}");
    assert.equal(normalizePath("/api/users/verifyPassword"), "/api/users/verifyPassword");
    assert.equal(normalizePath("/api/demo/bank_accounts/count"), "/api/demo/bank_accounts/count");
  });

  it("GraphQL 본문은 루트 필드로, 프래그먼트도 따라간다", () => {
    const body = JSON.stringify({ query: "query Q { ...F } fragment F on Query { listBankAccount { id } }" });
    assert.deepEqual(operationsOf(e(1, "POST", "/api/graphql", [], { body }), ["/api/graphql"]), ["graphql:Query.listBankAccount"]);
    const m = JSON.stringify({ query: "mutation A { createBankAccount(bankName: \"x\", accountNumber: \"1\") { id } } query B { x }", operationName: "A" });
    assert.deepEqual(operationsOf(e(1, "POST", "/api/graphql", [], { body: m }), ["/api/graphql"]), ["graphql:Mutation.createBankAccount"]);
    assert.deepEqual(operationsOf(e(1, "POST", "/api/graphql", [], { body: "{broken" }), ["/api/graphql"]), ["http:POST /api/graphql"]);
  });
});

describe("관측 지도", () => {
  const entries: ObservationEntry[] = [];
  for (let i = 0; i < 20; i++) entries.push(e(i, "GET", `/api/users/${i}`, ["src/app.ts", "src/user-routes.ts", "src/user-db.ts"]));
  entries.push(e(21, "POST", "/api/bankAccounts", ["src/app.ts", "src/bankaccount-routes.ts"], { status: 201 }));
  for (const [i, p] of ["/api/likes", "/api/comments", "/api/transactions", "/api/checkAuth"].entries()) entries.push(e(30 + i, "GET", p, ["src/app.ts"]));
  entries.push(e(22, "GET", "/api/notifications/stream", ["src/notification-stream.ts"], { streaming: true }));

  it("공용 파일을 분리하고 연산별 파일·상태를 센다", () => {
    const map = buildObservationMap(entries);
    assert.deepEqual(map.baseline, ["src/app.ts"]);
    assert.equal(map.streaming, 1);
    assert.deepEqual(
      map.operations.filter((o) => o.files.length).map((o) => [o.id, o.requests, o.statuses, o.files.map((f) => f.path)]),
      [
        ["http:GET /api/notifications/stream", 1, { "200": 1 }, ["src/notification-stream.ts"]],
        ["http:GET /api/users/{id}", 20, { "200": 20 }, ["src/user-db.ts", "src/user-routes.ts"]],
        ["http:POST /api/bankAccounts", 1, { "201": 1 }, ["src/bankaccount-routes.ts"]],
      ],
    );
  });

  it("연산 종류가 적으면 공용 파일을 정하지 않는다(반복 호출만으로는 공용이 아니다)", () => {
    assert.deepEqual(buildObservationMap(entries.slice(0, 21)).baseline, []);
  });

  it("관측 어댑터: 바뀐 파일을 실행한 연산, 공용 파일이면 전부", () => {
    const a = observationAdapter(buildObservationMap(entries));
    const ctx = (path: string) => ({ repo: ".", base: "b", head: "h", changes: [{ path, status: "modified" as const }] });
    const r1 = a.analyze(ctx("src/user-db.ts"));
    assert.deepEqual(r1.operations, [
      { id: "http:GET /api/users/{id}", change: "behavior-may-change", nature: "unknown", evidence: [{ kind: "observed-execution", path: ["src/user-db.ts", "http:GET /api/users/{id}"] }] },
    ]);
    assert.deepEqual(r1.roles, { "src/user-db.ts": "reachable-source" });
    assert.equal(a.analyze(ctx("src/app.ts")).operations.length, 7);
    assert.deepEqual(a.analyze(ctx("README.md")).operations, []);
  });

  it("JSONL 읽기", () => {
    assert.equal(parseObservations('{"seq":1,"method":"GET","path":"/","status":200,"files":[]}\n\n').length, 1);
  });
});

describe("지도 해시", () => {
  it("키 순서와 무관하고, 리비전이 다르면 다르다", () => {
    const entries = [e(1, "GET", "/api/a", ["src/a.ts"])];
    const m = buildObservationMap(entries, { rev: "abc" });
    assert.equal(m.rev, "abc");
    const reordered = Object.fromEntries(Object.entries(m).reverse()) as unknown as typeof m;
    assert.equal(mapSha256(reordered), mapSha256(m));
    assert.match(mapSha256(m), /^[0-9a-f]{64}$/);
    assert.notEqual(mapSha256(buildObservationMap(entries, { rev: "def" })), mapSha256(m));
    assert.equal("rev" in buildObservationMap(entries), false);
  });
});
