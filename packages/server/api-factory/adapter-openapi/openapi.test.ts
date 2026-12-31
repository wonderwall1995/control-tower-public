import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { analyze, canonicalJson } from "../core/index.ts";

import { buildOpenapiModel, openapiAdapter, openapiSpecFiles } from "./index.ts";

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

const spec = (o: { orderProps: string; summary?: string; extraPath?: string }) => `openapi: 3.0.3
info: { title: demo, version: "1" }
paths:
  /orders:
    get:
      summary: ${o.summary ?? "list orders"}
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Order" } }
    post:
      requestBody:
        content:
          application/json:
            schema: { $ref: "#/components/schemas/OrderInput" }
      responses:
        "201": { description: created }
  /orders/{id}:
    parameters:
      - { name: id, in: path, required: true, schema: { type: string } }
    get:
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Order" }
${o.extraPath ?? ""}
components:
  schemas:
    Order:
      type: object
      description: an order
      properties:
${o.orderProps}
    OrderInput:
      type: object
      properties:
        sku: { type: string }
`;
const PROPS_0 = "        id: { type: string }\n        description: { type: string }";

before(() => {
  repo = mkdtempSync(join(tmpdir(), "adapter-openapi-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  put("api/openapi.yaml", spec({ orderProps: PROPS_0 }));
  put("package.json", '{ "name": "x" }\n');
  put("config/app.yaml", "port: 8080\n");
  commit("c0");

  // c1: summary만 변경(영향 없음), 설정 파일 변경(명세 아님)
  put("api/openapi.yaml", spec({ orderProps: PROPS_0, summary: "list all orders" }));
  put("config/app.yaml", "port: 9090\n");
  commit("c1");

  // c2: 이름이 description인 속성의 타입 변경(문서 키로 오인하면 안 됨), 연산 추가
  put(
    "api/openapi.yaml",
    spec({
      orderProps: "        id: { type: string }\n        description: { type: integer }",
      // /orders/{id} 항목의 마지막 메서드 뒤에 붙는다
      extraPath: '    delete:\n      responses:\n        "204": { description: gone }\n',
    }),
  );
  commit("c2");

  // c3: 깨진 YAML
  put("api/openapi.yaml", "openapi: 3.0.3\npaths: [\n");
  commit("c3");
});
after(() => rmSync(repo, { recursive: true, force: true }));

const run = (base: number, head: number) => analyze({ repo, base: revs[base]!, head: revs[head]! }, [openapiAdapter()]);

describe("OpenAPI 어댑터", () => {
  it("문서용 변경과 명세가 아닌 yaml 변경은 연산 영향이 없다", () => {
    const r = run(0, 1);
    assert.deepEqual(r.operations, []);
    const roles = Object.fromEntries(r.changedFiles.map((f) => [f.path, f.role]));
    assert.equal(roles["api/openapi.yaml"], "schema");
    assert.equal(roles["config/app.yaml"], "config");
  });

  it("컴포넌트 속성 변화는 그것을 참조하는 연산만 바꾸고, 연산 추가를 낸다", () => {
    const r = run(1, 2);
    assert.deepEqual(
      r.operations.map((o) => [o.id, o.change, o.evidence.map((e) => e.path)]),
      [
        ["http:DELETE /orders/{id}", "added", [["api/openapi.yaml", "http:DELETE /orders/{id}"]]],
        ["http:GET /orders", "signature-changed", [["api/openapi.yaml", "type:components/schemas/Order", "http:GET /orders"]]],
        ["http:GET /orders/{id}", "signature-changed", [["api/openapi.yaml", "type:components/schemas/Order", "http:GET /orders/{id}"]]],
      ],
    );
  });

  it("깨진 명세는 거짓 삭제 없이 미해결로 보고한다", () => {
    const r = run(2, 3);
    assert.deepEqual(r.operations, []);
    assert.deepEqual(r.unresolved.map((u) => [u.path, u.kind]), [["api/openapi.yaml", "unparsable-source"]]);
  });

  it("같은 입력이면 같은 출력", () => {
    assert.equal(canonicalJson(run(0, 2)), canonicalJson(run(0, 2)));
  });

  it("Swagger 2.0 definitions 참조와 외부 $ref 보고", () => {
    const body = (t: string) => `swagger: "2.0"
paths:
  /pets:
    get:
      responses:
        "200": { description: ok, schema: { $ref: "#/definitions/Pet" } }
  /toys:
    get:
      responses:
        "200": { description: ok, schema: { $ref: "./toy.yaml" } }
definitions:
  Pet: { type: object, properties: { name: { type: ${t} } } }
`;
    const b = buildOpenapiModel([{ path: "swagger.yaml", body: body("string") }]);
    const a = buildOpenapiModel([{ path: "swagger.yaml", body: body("integer") }]);
    assert.deepEqual([...a.model.operations.keys()], ["http:GET /pets", "http:GET /toys"]);
    assert.deepEqual(a.model.operations.get("http:GET /pets")?.refs, ["definitions/Pet"]);
    assert.notEqual(a.model.types.get("definitions/Pet")?.shape, b.model.types.get("definitions/Pet")?.shape);
    assert.equal(a.complete, true);
    assert.match(a.unresolved[0]?.detail ?? "", /외부 \$ref\(\.\/toy\.yaml\)/);
  });

  it("보안 요구 변경은 서명 변경이다", () => {
    const body = (sec: string) => `openapi: 3.1.0\nsecurity: ${sec}\npaths:\n  /a:\n    get:\n      responses: { "200": { description: ok } }\n`;
    const b = buildOpenapiModel([{ path: "o.yaml", body: body("[]") }]).model;
    const a = buildOpenapiModel([{ path: "o.yaml", body: body("[{ bearer: [] }]") }]).model;
    assert.notEqual(b.operations.get("http:GET /a")?.shape, a.operations.get("http:GET /a")?.shape);
  });

  it("연산 수준 확장 키는 기본으로 서명에 넣고, 무시 목록으로 뺄 수 있다", () => {
    const body = (perm: string, hist: string) =>
      `openapi: 3.0.3
paths:
  /a:
    get:
      x-permission: ${perm}
      x-history: ${hist}
      responses: { "200": { description: ok } }
`;
    const shape = (b: string, ignore?: string[]) =>
      buildOpenapiModel([{ path: "o.yaml", body: b }], ignore ? { ignoreExtensions: ignore } : {}).model.operations.get("http:GET /a")?.shape;
    assert.notEqual(shape(body("asset.read", "v1")), shape(body("asset.write", "v1")), "권한 변경은 서명 변경");
    assert.notEqual(shape(body("asset.read", "v1")), shape(body("asset.read", "v2")), "기본은 모든 확장 키 포함");
    assert.equal(shape(body("asset.read", "v1"), ["x-history"]), shape(body("asset.read", "v2"), ["x-history"]), "무시 목록");
  });

  it("들여쓴 openapi 키(의존성 목록 등)는 명세로 보지 않는다", () => {
    const files: Record<string, string> = {
      "mobile/pubspec.yaml": `name: app
dependencies:
  openapi:
    path: openapi
`,
      "api/openapi.json": `{
  "openapi": "3.0.0",
  "paths": {}
}
`,
      "min/api.json": '{"swagger":"2.0","paths":{}}',
    };
    const view = { files: () => Object.keys(files).sort(), read: (_r: string, p: string) => files[p] };
    assert.deepEqual(openapiSpecFiles(view, "HEAD"), ["api/openapi.json", "min/api.json"]);
  });
});
