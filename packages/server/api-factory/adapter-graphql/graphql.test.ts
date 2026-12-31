import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { analyze, canonicalJson } from "../core/index.ts";

import { buildGraphqlModel, graphqlAdapter, graphqlSpecFiles } from "./index.ts";

let repo = "";
const revs: string[] = [];
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const put = (path: string, body: string) => {
  const full = join(repo, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
};
const commit = (msg: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", msg);
  revs.push(git("rev-parse", "HEAD"));
};

const SCHEMA_1 = `
"""주문 조회"""
type Query {
  order(id: ID!): Order
  orders(first: Int = 10): [Order!]!
  ping: String
}
type Mutation { createOrder(input: OrderInput!): Order }
type Order { id: ID! items: [Item!]! }
type Item { sku: String! }
input OrderInput { sku: String! }
`;

before(() => {
  repo = mkdtempSync(join(tmpdir(), "adapter-graphql-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  put("schema/schema.graphql", SCHEMA_1);
  put("client/orders.graphql", "query Orders { orders { id } }\n");
  put("tests/fixture.graphql", "type Query { fake: Int }\n");
  put("src/resolver.ts", "export const a = 1\n");
  commit("c0");

  // c1: Item에 필드 추가(간접 영향), 설명만 변경(영향 없음), 새 연산을 extend로 다른 파일에 추가, 소스 변경
  put("schema/schema.graphql", SCHEMA_1.replace("주문 조회", "주문 조회 API").replace("type Item { sku: String! }", "type Item { sku: String! qty: Int }"));
  put("schema/health.graphql", "extend type Query { health: String }\n");
  put("client/orders.graphql", "query Orders { orders { id items { sku } } }\n");
  put("src/resolver.ts", "export const a = 2\n");
  commit("c1");

  // c2: 기본값 변경, 연산 삭제
  put("schema/schema.graphql", SCHEMA_1.replace("first: Int = 10", "first: Int = 20").replace("  ping: String\n", ""));
  put("schema/health.graphql", "extend type Query { health: String }\n");
  commit("c2");

  // c3: 깨진 스키마
  put("schema/schema.graphql", "type Query { broken(: }\n");
  commit("c3");
});
after(() => rmSync(repo, { recursive: true, force: true }));

const run = (base: number, head: number) => analyze({ repo, base: revs[base]!, head: revs[head]! }, [graphqlAdapter()]);

describe("GraphQL SDL 어댑터", () => {
  it("명세 파일 후보에서 테스트·node_modules를 뺀다", () => {
    assert.deepEqual(graphqlSpecFiles(["a.graphql", "tests/x.graphql", "src/__fixtures__/f.graphql", "node_modules/p/s.gql", "b.GRAPHQLS", "c.GQLS", "c.ts"]), ["a.graphql", "b.GRAPHQLS"]);
  });

  it("간접 참조 타입 변화·extend 추가를 낸다. 설명 변화와 클라이언트 질의 문서는 무시한다", () => {
    const r = run(0, 1);
    assert.deepEqual(
      r.operations.map((o) => [o.id, o.change, o.evidence.map((e) => e.path)]),
      [
        ["graphql:Mutation.createOrder", "signature-changed", [["schema/schema.graphql", "type:Item", "type:Order", "graphql:Mutation.createOrder"]]],
        ["graphql:Query.health", "added", [["schema/health.graphql", "graphql:Query.health"]]],
        ["graphql:Query.order", "signature-changed", [["schema/schema.graphql", "type:Item", "type:Order", "graphql:Query.order"]]],
        ["graphql:Query.orders", "signature-changed", [["schema/schema.graphql", "type:Item", "type:Order", "graphql:Query.orders"]]],
      ],
    );
    const roles = Object.fromEntries(r.changedFiles.map((f) => [f.path, f.role]));
    assert.equal(roles["schema/schema.graphql"], "schema");
    assert.equal(roles["schema/health.graphql"], "schema");
    // 코드 쪽 변경은 이 어댑터가 연산으로 잇지 못한다. 조용히 버리지 않고 미해결로 남는다.
    assert.deepEqual(r.unresolved.map((u) => [u.path, u.kind]), [["src/resolver.ts", "unclassified-file"]]);
  });

  it("인자 기본값 변화와 연산 삭제", () => {
    const r = run(1, 2);
    assert.deepEqual(
      r.operations.map((o) => [o.id, o.change]),
      [
        ["graphql:Mutation.createOrder", "signature-changed"],
        ["graphql:Query.order", "signature-changed"],
        ["graphql:Query.orders", "signature-changed"],
        ["graphql:Query.ping", "removed"],
      ],
    );
    const orders = r.operations.find((o) => o.id === "graphql:Query.orders")!;
    assert.deepEqual(orders.evidence.map((e) => e.path), [
      ["schema/schema.graphql", "graphql:Query.orders"],
      ["schema/schema.graphql", "type:Item", "type:Order", "graphql:Query.orders"],
    ]);
  });

  it("깨진 스키마는 거짓 삭제 없이 미해결로 보고한다", () => {
    const r = run(2, 3);
    assert.deepEqual(r.operations, []);
    assert.deepEqual(r.unresolved.map((u) => [u.path, u.kind]), [["schema/schema.graphql", "unparsable-source"]]);
  });

  it("같은 입력이면 같은 출력", () => {
    assert.equal(canonicalJson(run(0, 2)), canonicalJson(run(0, 2)));
  });

  it("타입 정의가 없는 참조는 스키마 구성 실패로 보고한다", () => {
    const b = buildGraphqlModel([{ path: "a.graphql", body: "type Query { x: Missing }" }]);
    assert.equal(b.complete, false);
    assert.equal(b.unresolved[0]?.kind, "unparsable-source");
  });

  it("인터페이스 구현 타입이 늘면 인터페이스를 돌려주는 연산이 바뀐다", () => {
    const base = "type Query { node(id: ID!): Node } interface Node { id: ID! } type A implements Node { id: ID! }";
    const b = buildGraphqlModel([{ path: "s.graphql", body: base }]).model;
    const a = buildGraphqlModel([{ path: "s.graphql", body: base + " type B implements Node { id: ID! }" }]).model;
    assert.notEqual(b.types.get("Node")?.shape, a.types.get("Node")?.shape);
  });
});
