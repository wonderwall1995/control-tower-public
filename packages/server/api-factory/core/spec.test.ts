import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { diffSpecs, fromSpecAdapter, type RepoView, type SpecAdapter, type SpecItem, type SpecModel } from "./index.ts";

const item = (file: string, shape: string, refs: string[] = []): SpecItem => ({ file, shape, refs });
const model = (ops: [string, SpecItem][], types: [string, SpecItem][] = []): SpecModel => ({
  operations: new Map(ops),
  types: new Map(types),
});

describe("diffSpecs", () => {
  const types = (itemShape: string): [string, SpecItem][] => [
    ["Order", item("t.graphql", "type Order { items }", ["Item"])],
    ["Item", item("t.graphql", itemShape)],
    ["Other", item("t.graphql", "type Other")],
  ];
  const before = model(
    [
      ["q:order", item("s.graphql", "order: Order", ["Order"])],
      ["q:other", item("s.graphql", "other: Other", ["Other"])],
      ["q:gone", item("s.graphql", "gone: Int")],
    ],
    types("type Item { sku }"),
  );

  it("추가·삭제·간접 참조 타입 변화를 근거 경로와 함께 낸다", () => {
    const after = model(
      [
        ["q:order", item("s.graphql", "order: Order", ["Order"])],
        ["q:other", item("s.graphql", "other: Other", ["Other"])],
        ["q:new", item("s2.graphql", "new: Int")],
      ],
      types("type Item { sku qty }"),
    );
    assert.deepEqual(diffSpecs(before, after), [
      { id: "q:gone", change: "removed", nature: "unknown", evidence: [{ kind: "schema-diff", path: ["s.graphql", "q:gone"] }] },
      { id: "q:new", change: "added", nature: "unknown", evidence: [{ kind: "schema-diff", path: ["s2.graphql", "q:new"] }] },
      {
        id: "q:order",
        change: "signature-changed",
        nature: "unknown",
        evidence: [{ kind: "schema-diff", path: ["t.graphql", "type:Item", "type:Order", "q:order"] }],
      },
    ]);
  });

  it("바뀌지 않으면 아무것도 내지 않는다", () => {
    assert.deepEqual(diffSpecs(before, before), []);
  });

  it("연산 자체의 모양 변화", () => {
    const after = model([...before.operations].map(([k, v]) => [k, k === "q:gone" ? item(v.file, "gone(x: Int): Int") : v]), [...before.types]);
    assert.deepEqual(diffSpecs(before, after).map((o) => [o.id, o.change, o.evidence[0]?.path]), [["q:gone", "signature-changed", ["s.graphql", "q:gone"]]]);
  });

  it("참조 순환이 있어도 끝난다", () => {
    const m = (shape: string) =>
      model([["q:a", item("s", "a: A", ["A"])]], [
        ["A", item("s", shape, ["B"])],
        ["B", item("s", "B", ["A"])],
      ]);
    assert.equal(diffSpecs(m("A1"), m("A2")).length, 1);
  });
});

describe("fromSpecAdapter", () => {
  const view: RepoView = { files: () => ["api.spec"], read: () => "" };
  let builds = 0;
  const sa = (complete: boolean): SpecAdapter => ({
    name: "fake",
    version: "0",
    specFiles: (_v, rev) => (rev === "none" ? [] : ["api.spec"]),
    build: (_v, rev) => {
      builds++;
      return {
        model: model(rev === "h" ? [["op", item("api.spec", "x")]] : []),
        unresolved: complete ? [] : [{ kind: "unparsable-source", path: "api.spec", detail: "broken" }],
        complete,
      };
    },
  });

  it("명세 파일이 바뀌지 않으면 파싱하지 않는다", () => {
    builds = 0;
    const a = fromSpecAdapter(sa(true), { view: () => view });
    const r = a.analyze({ repo: ".", base: "b", head: "h", changes: [{ path: "src/x.ts", status: "modified" }] });
    assert.equal(builds, 0);
    assert.deepEqual(r.operations, []);
  });

  it("명세가 바뀌면 비교하고, 역할을 schema로 싣는다", () => {
    const a = fromSpecAdapter(sa(true), { view: () => view });
    const r = a.analyze({ repo: ".", base: "b", head: "h", changes: [{ path: "api.spec", status: "modified" }] });
    assert.deepEqual(r.roles, { "api.spec": "schema" });
    assert.deepEqual(r.operations.map((o) => [o.id, o.change]), [["op", "added"]]);
  });

  it("불완전한 모델이면 거짓 추가·삭제를 내지 않고 미해결만 보고한다", () => {
    const a = fromSpecAdapter(sa(false), { view: () => view });
    const r = a.analyze({ repo: ".", base: "b", head: "h", changes: [{ path: "api.spec", status: "modified" }] });
    assert.deepEqual(r.operations, []);
    assert.equal(r.unresolved.length, 2);
  });

  it("head에 명세가 없어도 base에 있으면 감지한다", () => {
    const a = fromSpecAdapter(sa(true), { view: () => view });
    assert.equal(a.detect(".", "none", "b"), true);
    assert.equal(a.detect(".", "none", "none"), false);
  });
});
