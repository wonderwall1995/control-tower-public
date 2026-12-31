import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  analyze,
  canonicalJson,
  diffOperations,
  fromGraphAdapter,
  GraphBuilder,
  nodeId,
  propagate,
  type GraphAdapter,
} from "./index.ts";

/*
 * 작은 예제 그래프:
 *   schema(def) ─defines→ Query.orders, Mutation.createOrder
 *   src/orders/resolver.ts (def of both) ─imports→ src/orders/repo.ts ─imports→ src/db.ts
 *   src/orders/repo.ts ─writes→ Order
 *   resolver → x1 → x2 → x3 (imports): x3에서 정의 파일까지 역 import 3단계, 한도 검사용
 *   테스트: orders(exercises Query.orders), db(test-imports db.ts), other(test-imports 하니스 setup → db.ts)
 */
function sample() {
  const g = new GraphBuilder();
  const file = (p: string) => g.node({ id: nodeId.file(p), kind: "file", path: p });
  for (const p of ["src/orders/resolver.ts", "src/orders/repo.ts", "src/db.ts", "src/lonely.ts", "src/x1.ts", "src/x2.ts", "src/x3.ts"]) file(p);
  g.node({ id: nodeId.operation("graphql:Query.orders"), kind: "operation", signature: "[Order]" });
  g.node({ id: nodeId.operation("graphql:Mutation.createOrder"), kind: "operation", signature: "(input) Order" });
  for (const name of ["orders", "createOrder"]) {
    const d = nodeId.definition("src/orders/resolver.ts", name);
    g.node({ id: d, kind: "definition", path: "src/orders/resolver.ts" });
    g.edge(d, "defines", nodeId.operation(name === "orders" ? "graphql:Query.orders" : "graphql:Mutation.createOrder"));
  }
  g.edge(nodeId.file("src/orders/resolver.ts"), "imports", nodeId.file("src/orders/repo.ts"));
  g.edge(nodeId.file("src/orders/repo.ts"), "imports", nodeId.file("src/db.ts"));
  g.node({ id: nodeId.dataModel("Order"), kind: "data-model" });
  g.edge(nodeId.file("src/orders/repo.ts"), "writes", nodeId.dataModel("Order"));
  // 3단계 사슬: x3 → x2 → x1 → resolver. x3에서 resolver까지는 역 import 3단계.
  g.edge(nodeId.file("src/orders/resolver.ts"), "imports", nodeId.file("src/x1.ts"));
  g.edge(nodeId.file("src/x1.ts"), "imports", nodeId.file("src/x2.ts"));
  g.edge(nodeId.file("src/x2.ts"), "imports", nodeId.file("src/x3.ts"));
  // 테스트와 하니스
  g.node({ id: nodeId.test("test/orders.test.ts"), kind: "test", path: "test/orders.test.ts" });
  g.node({ id: nodeId.test("test/db.test.ts"), kind: "test", path: "test/db.test.ts" });
  g.node({ id: nodeId.test("test/other.test.ts"), kind: "test", path: "test/other.test.ts" });
  g.node({ id: nodeId.harness("test/setup.ts"), kind: "harness", path: "test/setup.ts" });
  g.edge(nodeId.test("test/orders.test.ts"), "exercises", nodeId.operation("graphql:Query.orders"));
  g.edge(nodeId.test("test/db.test.ts"), "test-imports", nodeId.file("src/db.ts"));
  g.edge(nodeId.test("test/other.test.ts"), "test-imports", nodeId.harness("test/setup.ts"));
  g.edge(nodeId.harness("test/setup.ts"), "harness-uses", nodeId.file("src/db.ts"));
  return g;
}

describe("GraphBuilder", () => {
  it("종류가 맞지 않는 간선을 거부한다", () => {
    const g = sample();
    g.edge(nodeId.dataModel("Order"), "imports", nodeId.file("src/db.ts"));
    assert.throws(() => g.build(), /imports는 data-model → file/);
  });
  it("없는 노드를 가리키는 간선을 거부한다", () => {
    assert.throws(() => sample().edge(nodeId.file("nope.ts"), "imports", nodeId.file("src/db.ts")).build(), /없는 노드/);
  });
  it("같은 id를 다른 내용으로 두 번 넣으면 거부한다", () => {
    assert.throws(() => sample().node({ id: nodeId.operation("graphql:Query.orders"), kind: "operation", signature: "x" }), /두 번/);
  });
  it("path 규칙을 지킨다", () => {
    assert.throws(() => new GraphBuilder().node({ id: "file:a", kind: "file" }), /path가 필요하다/);
    assert.throws(() => new GraphBuilder().node({ id: "data-model:a", kind: "data-model", path: "a" }), /없어야 한다/);
  });
  it("추가 순서와 무관하게 같은 그래프를 낸다", () => {
    const a = sample().build();
    const b = new GraphBuilder();
    for (const n of [...a.nodes].reverse()) b.node(n);
    for (const e of [...a.edges].reverse()) b.edge(e.from, e.kind, e.to);
    assert.equal(canonicalJson(b.build()), canonicalJson(a));
  });
});

describe("propagate", () => {
  const g = sample().build();

  it("정의 파일 변경은 definition-changed, 성격은 import를 따라 db-write", () => {
    const p = propagate(g, ["src/orders/resolver.ts"]);
    assert.deepEqual(p.operations.map((o) => o.id), ["graphql:Mutation.createOrder", "graphql:Query.orders"]);
    assert.deepEqual(p.operations[1]?.evidence, [{ kind: "definition-changed", path: ["src/orders/resolver.ts", "graphql:Query.orders"] }]);
    assert.equal(p.operations[1]?.nature, "db-write");
    assert.equal(p.roles["src/orders/resolver.ts"], "operation-definition");
  });

  it("2단계 떨어진 파일은 실제 경로를 근거로 남긴다", () => {
    const p = propagate(g, ["src/db.ts"]);
    const op = p.operations.find((o) => o.id === "graphql:Query.orders");
    assert.deepEqual(op?.evidence, [
      { kind: "reaches-changed-file", path: ["src/db.ts", "src/orders/repo.ts", "src/orders/resolver.ts", "graphql:Query.orders"] },
    ]);
    assert.equal(p.roles["src/db.ts"], "reachable-source");
  });

  it("단계 한도 밖은 연산으로 내지 않고 미해결로 보고한다", () => {
    const p = propagate(g, ["src/x3.ts"]);
    assert.equal(p.operations.length, 0);
    assert.equal(p.unresolved[0]?.path, "src/x3.ts");
    assert.equal(propagate(g, ["src/x3.ts"], { maxImportDepth: 3 }).operations.length, 2);
  });

  it("테스트 영향: 연산·직접 import·하니스 세 경로", () => {
    const p = propagate(g, ["src/db.ts"]);
    assert.deepEqual(p.affectedTests, [
      { path: "test/db.test.ts", via: "direct-import" },
      { path: "test/orders.test.ts", via: "operation" },
      { path: "test/other.test.ts", via: "harness" },
    ]);
  });

  it("하니스 자체가 바뀌면 하니스를 쓰는 테스트가 영향받는다", () => {
    const p = propagate(g, ["test/setup.ts"]);
    assert.deepEqual(p.affectedTests, [{ path: "test/other.test.ts", via: "harness" }]);
    assert.equal(p.roles["test/setup.ts"], "test-harness");
  });

  it("어디에도 닿지 않는 소스는 미해결", () => {
    assert.deepEqual(propagate(g, ["src/lonely.ts"]).unresolved.map((u) => u.path), ["src/lonely.ts"]);
  });
});

describe("diffOperations", () => {
  it("추가·삭제·서명 변경을 구분한다", () => {
    const before = sample().build();
    const g = new GraphBuilder();
    for (const n of before.nodes) {
      if (n.id === nodeId.operation("graphql:Mutation.createOrder")) continue;
      if (n.id === nodeId.operation("graphql:Query.orders")) g.node({ ...n, signature: "[Order!]!" });
      else g.node(n);
    }
    g.node({ id: nodeId.operation("graphql:Query.order"), kind: "operation", signature: "Order" });
    for (const e of before.edges) if (!e.to.endsWith("createOrder")) g.edge(e.from, e.kind, e.to);
    assert.deepEqual(diffOperations(before, g.build()), {
      added: ["graphql:Query.order"],
      removed: ["graphql:Mutation.createOrder"],
      changed: ["graphql:Query.orders"],
    });
  });
});

/*
 * 장난감 어댑터: 실제 스택 대신 아주 단순한 표기를 읽는다. base·head 두 시점 결합을 실제 Git으로 검증하는 용도다.
 *   // op: <연산> <서명>       이 파일이 연산을 정의
 *   import "./x.ts"            상대 import
 *   // writes: <모델>
 *   test/*.test.ts 의 // exercises: <연산>
 */
const toy: GraphAdapter = {
  name: "toy",
  version: "0.0.1",
  detect: (repo, rev) => repo.files(rev).some((f) => f.endsWith(".ts")),
  build(repo, rev) {
    const g = new GraphBuilder();
    const files = repo.files(rev).filter((f) => f.endsWith(".ts"));
    for (const f of files) {
      const text = repo.read(rev, f) ?? "";
      const isTest = f.endsWith(".test.ts");
      const self = isTest ? nodeId.test(f) : nodeId.file(f);
      g.node({ id: self, kind: isTest ? "test" : "file", path: f });
      for (const m of text.matchAll(/^\/\/ op: (\S+) (.*)$/gm)) {
        const op = `toy:${m[1]}`;
        g.node({ id: nodeId.operation(op), kind: "operation", signature: m[2] as string });
        const d = nodeId.definition(f, m[1] as string);
        g.node({ id: d, kind: "definition", path: f });
        g.edge(d, "defines", nodeId.operation(op));
      }
      for (const m of text.matchAll(/^import "(\.[^"]+)"/gm)) {
        const target = posix.normalize(posix.join(posix.dirname(f), m[1] as string));
        g.node({ id: nodeId.file(target), kind: "file", path: target });
        g.edge(self, isTest ? "test-imports" : "imports", nodeId.file(target));
      }
      for (const m of text.matchAll(/^\/\/ writes: (\S+)$/gm)) {
        g.node({ id: nodeId.dataModel(m[1] as string), kind: "data-model" });
        g.edge(self, "writes", nodeId.dataModel(m[1] as string));
      }
      for (const m of text.matchAll(/^\/\/ exercises: (\S+)$/gm)) g.edge(self, "exercises", nodeId.operation(`toy:${m[1]}`));
    }
    return { graph: g.build(), unresolved: [] };
  },
};

describe("fromGraphAdapter — base·head 두 시점", () => {
  let repo = "";
  let c1 = "";
  let c2 = "";
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  const put = (path: string, body: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  };

  before(() => {
    repo = mkdtempSync(join(tmpdir(), "impact-graph-"));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "test");
    git("config", "commit.gpgsign", "false");
    git("config", "core.autocrlf", "false");
    put("src/orders.ts", '// op: Query.orders [Order]\n// op: Query.legacy Int\nimport "./repo.ts"\n');
    put("src/repo.ts", '// writes: Order\nimport "./helper.ts"\n');
    put("src/helper.ts", "export const h = 1\n");
    put("src/old.ts", '// op: Query.old Int\nimport "./gone.ts"\n');
    put("src/gone.ts", "export const g = 1\n");
    put("test/orders.test.ts", '// exercises: Query.orders\nimport "../src/helper.ts"\n');
    git("add", "-A");
    git("commit", "-q", "-m", "one");
    c1 = git("rev-parse", "HEAD");

    // 변경: 서명 변경(orders), 연산 삭제(legacy), 파일 삭제(old.ts → Query.old 삭제, gone.ts 삭제), 헬퍼 변경, 새 연산 추가
    put("src/orders.ts", '// op: Query.orders [Order!]!\nimport "./repo.ts"\n');
    put("src/helper.ts", "export const h = 2\n");
    put("src/new.ts", "// op: Mutation.create Order\n");
    rmSync(join(repo, "src/old.ts"));
    rmSync(join(repo, "src/gone.ts"));
    git("add", "-A");
    git("commit", "-q", "-m", "two");
    c2 = git("rev-parse", "HEAD");
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it("추가·삭제·서명 변경·도달을 모두 내고 근거를 붙인다", () => {
    const r = analyze({ repo, base: c1, head: c2 }, [fromGraphAdapter(toy)]);
    const byId = Object.fromEntries(r.operations.map((o) => [o.id, o]));
    assert.deepEqual(Object.keys(byId), ["toy:Mutation.create", "toy:Query.legacy", "toy:Query.old", "toy:Query.orders"]);
    assert.equal(byId["toy:Mutation.create"]?.change, "added");
    assert.equal(byId["toy:Query.legacy"]?.change, "removed");
    assert.equal(byId["toy:Query.old"]?.change, "removed");
    assert.equal(byId["toy:Query.orders"]?.change, "signature-changed");
    assert.equal(byId["toy:Query.orders"]?.nature, "db-write");
    // 삭제된 파일 gone.ts의 영향은 base 그래프에서만 보인다(두 시점 모델의 이유).
    assert.ok(
      byId["toy:Query.old"]?.evidence.some((e) => e.kind === "reaches-changed-file" && e.path.join(">") === "src/gone.ts>src/old.ts>toy:Query.old"),
    );
    assert.ok(
      byId["toy:Query.orders"]?.evidence.some((e) => e.path.join(">") === "src/helper.ts>src/repo.ts>src/orders.ts>toy:Query.orders"),
    );
    for (const op of r.operations) assert.ok(op.evidence.length > 0);
  });

  it("역할·테스트·미해결이 맞고 결과가 결정적이다", () => {
    const r = analyze({ repo, base: c1, head: c2 }, [fromGraphAdapter(toy)]);
    const role = Object.fromEntries(r.changedFiles.map((f) => [f.path, f.role]));
    assert.deepEqual(role, {
      "src/gone.ts": "reachable-source",
      "src/helper.ts": "reachable-source",
      "src/new.ts": "operation-definition",
      "src/old.ts": "operation-definition",
      "src/orders.ts": "operation-definition",
    });
    assert.deepEqual(r.affectedTests, [
      { path: "test/orders.test.ts", via: "direct-import" },
      { path: "test/orders.test.ts", via: "operation" },
    ]);
    assert.deepEqual(r.unresolved, []);
    assert.equal(canonicalJson(r), canonicalJson(analyze({ repo, base: "main~1", head: "main" }, [fromGraphAdapter(toy)])));
  });
});
