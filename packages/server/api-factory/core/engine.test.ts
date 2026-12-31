import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { analyze, canonicalJson, classifyGeneric, type Adapter } from "./index.ts";

let repo = "";
let c1 = "";
let c2 = "";

function git(...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}
function put(path: string, body: string) {
  const full = join(repo, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "impact-engine-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  put("src/orders/resolver.ts", "export const a = 1\n");
  put("src/util/old-name.ts", "export const keep = 'same content for rename detection'\n".repeat(5));
  put("README.md", "# demo\n");
  put("schema.graphql", "type Query { a: Int }\n");
  git("add", "-A");
  git("commit", "-q", "-m", "one");
  c1 = git("rev-parse", "HEAD");

  put("src/orders/resolver.ts", "export const a = 2\n");
  put("schema.graphql", "type Query { a: Int b: Int }\n");
  put("test/orders.test.ts", "// test\n");
  put("README.md", "# demo 2\n");
  put("logo.png", "x");
  put("weird.bin2", "x");
  git("mv", "src/util/old-name.ts", "src/util/new-name.ts");
  git("add", "-A");
  git("commit", "-q", "-m", "two");
  c2 = git("rev-parse", "HEAD");
});

after(() => rmSync(repo, { recursive: true, force: true }));

describe("analyze — 어댑터 없음", () => {
  it("diff의 모든 파일을 빠짐없이 싣는다 (누락 0)", () => {
    const r = analyze({ repo, base: c1, head: c2 });
    const diffCount = git("diff", "--name-only", "-M", c1, c2).split("\n").filter(Boolean).length;
    assert.equal(r.changedFiles.length, diffCount);
    assert.equal(r.summary.changedFiles, diffCount);
  });

  it("이름 변경을 한 항목으로 묶고 이전 경로를 남긴다", () => {
    const r = analyze({ repo, base: c1, head: c2 });
    const renamed = r.changedFiles.find((f) => f.path === "src/util/new-name.ts");
    assert.deepEqual(renamed, {
      path: "src/util/new-name.ts",
      previousPath: "src/util/old-name.ts",
      status: "renamed",
      role: "unknown",
    });
  });

  it("역할을 못 정한 파일은 전부 미해결로 보고한다", () => {
    const r = analyze({ repo, base: c1, head: c2 });
    const unknown = r.changedFiles.filter((f) => f.role === "unknown").map((f) => f.path);
    assert.deepEqual(r.unresolved.map((u) => u.path), unknown);
    assert.equal(r.unresolved.find((u) => u.path === "src/orders/resolver.ts")?.kind, "adapter-missing");
    assert.equal(r.unresolved.find((u) => u.path === "weird.bin2")?.kind, "unclassified-file");
  });

  it("같은 입력이면 바이트 단위로 같은 출력, 참조 이름과 무관", () => {
    const a = canonicalJson(analyze({ repo, base: c1, head: c2 }));
    const b = canonicalJson(analyze({ repo, base: "main~1", head: "main" }));
    assert.equal(a, b);
  });

  it("옵션처럼 보이는 참조는 거부한다", () => {
    assert.throws(() => analyze({ repo, base: "--output=x", head: c2 }));
  });
});

describe("analyze — 어댑터 결합", () => {
  const fake: Adapter = {
    name: "fake",
    version: "0.0.1",
    detect: () => true,
    analyze: (ctx) => ({
      roles: { "src/orders/resolver.ts": "operation-definition" },
      operations: [
        { id: "graphql:Query.b", change: "added", nature: "unknown", evidence: [{ kind: "schema-diff", path: ["schema.graphql"] }] },
        { id: "graphql:Query.a", change: "behavior-may-change", nature: "db-read", evidence: [{ kind: "definition-changed", path: ["src/orders/resolver.ts"] }] },
        { id: "graphql:Query.a", change: "behavior-may-change", nature: "unknown", evidence: [{ kind: "definition-changed", path: ["src/orders/resolver.ts"] }] },
      ],
      affectedTests: [{ path: "test/orders.test.ts", via: "operation" }],
      unresolved: ctx.changes.some((c) => c.path === "src/util/new-name.ts")
        ? [{ kind: "unparsable-source", path: "src/util/new-name.ts", detail: "예시" }]
        : [],
    }),
  };

  it("어댑터 역할이 일반 분류보다 우선하고, 같은 연산은 근거를 합쳐 하나로 낸다", () => {
    const r = analyze({ repo, base: c1, head: c2, trigger: { kind: "merge", prNumber: 7 } }, [fake]);
    assert.equal(r.changedFiles.find((f) => f.path === "src/orders/resolver.ts")?.role, "operation-definition");
    assert.deepEqual(r.operations.map((o) => o.id), ["graphql:Query.a", "graphql:Query.b"]);
    assert.equal(r.operations[0]?.evidence.length, 1);
    assert.equal(r.operations[0]?.nature, "db-read");
    assert.deepEqual(r.engine.adapters, [{ name: "fake", version: "0.0.1" }]);
    assert.equal(r.input.trigger?.prNumber, 7);
    assert.equal(r.summary.added, 1);
  });

  it("근거 없는 연산을 내는 어댑터는 거부한다", () => {
    const bad: Adapter = { ...fake, analyze: () => ({ roles: {}, operations: [{ id: "x", change: "added", nature: "unknown", evidence: [] }], affectedTests: [], unresolved: [] }) };
    assert.throws(() => analyze({ repo, base: c1, head: c2 }, [bad]), /근거 없는 연산/);
  });
});

describe("classifyGeneric", () => {
  const cases: [string, string][] = [
    ["schema.graphql", "schema"],
    ["api/openapi.yaml", "schema"],
    ["prisma/schema.prisma", "schema"],
    ["src/__generated__/types.ts", "generated"],
    ["docs/guide.md", "doc"],
    ["test/integration/a.test.ts", "test"],
    ["src/foo.spec.ts", "test"],
    ["pkg/handler_test.go", "test"],
    ["package.json", "config"],
    [".github/workflows/ci.yml", "config"],
    ["vite.config.ts", "config"],
    ["assets/logo.png", "ignored"],
    ["src/orders/resolver.ts", "unknown"],
  ];
  for (const [path, role] of cases) it(`${path} → ${role}`, () => assert.equal(classifyGeneric(path), role));
});
