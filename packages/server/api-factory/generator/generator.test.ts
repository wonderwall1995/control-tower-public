import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";

import type { ObservationEntry } from "../observer-node/index.ts";

import { executeCase, freshLike, pointerGet, shapeMismatch } from "./runtime/runtime.ts";
import {
  bestFlow,
  clientOfPath,
  clientUsage,
  commitOutputs,
  indexTrace,
  lintCase,
  pathTemplate,
  prepareOutputs,
  renderCase,
  traceSliceGenerator,
  writeCases,
  type CaseSpec,
  type ClientProfile,
} from "./index.ts";

// ── 합성 녹화: 가입 → (다른 가입) → 로그인 → 계좌 생성 → (무관한 조회) → 계좌 삭제 ──
const j = (v: unknown) => JSON.stringify(v);
const trace: ObservationEntry[] = [
  { seq: 1, method: "POST", path: "/api/users", status: 201, files: [], body: j({ username: "홍길동", password: "1234", type: "user" }), resBody: j({ user: { id: "u1AbCdEf9", username: "홍길동" } }) },
  { seq: 2, method: "POST", path: "/api/users", status: 201, files: [], body: j({ username: "김철수", password: "5678", type: "user" }), resBody: j({ user: { id: "u2XyZwVu8", username: "김철수" } }) },
  { seq: 3, method: "POST", path: "/api/login", status: 200, files: [], body: j({ username: "홍길동", password: "1234" }), resBody: j({ ok: true }), cookieOut: ["h1"] },
  { seq: 4, method: "POST", path: "/api/bankAccounts", status: 200, files: [], cookieIn: ["h1"], body: j({ bankName: "Bank9x", kind: "checking" }), resBody: j({ account: { id: "acc8Zq7Lm", bankName: "Bank9x" } }) },
  { seq: 5, method: "GET", path: "/api/notifications", status: 200, files: [], cookieIn: ["h1"], resBody: j({ results: [] }) },
  { seq: 6, method: "DELETE", path: "/api/bankAccounts/acc8Zq7Lm", status: 200, files: [], cookieIn: ["h1"], resBody: j({ ok: true }) },
  { seq: 7, method: "GET", path: "/api/bankAccounts", status: 304, files: [], cookieIn: ["h1"] },
];

// ── 같은 규칙의 가짜 API: 아이디 중복 409, 세션 필요, 계좌 주인만 삭제 ──
let server: http.Server;
let base = "";
before(async () => {
  const users = new Map<string, { id: string; password: string }>();
  const sessions = new Map<string, string>();
  const accounts = new Map<string, { owner: string; bankName: string }>();
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, string>) : {};
      const send = (status: number, v: unknown, h: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...h });
        res.end(JSON.stringify(v));
      };
      const sid = /sid=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
      const me = sid ? sessions.get(sid) : undefined;
      const url = req.url ?? "";
      if (req.method === "POST" && url === "/api/users") {
        if (users.has(body["username"]!)) return send(409, { error: "exists" });
        if (body["type"] !== "user") return send(422, { error: "type" });
        const id = `u${randomBytes(4).toString("hex")}`;
        users.set(body["username"]!, { id, password: body["password"]! });
        return send(201, { user: { id, username: body["username"] } });
      }
      if (req.method === "POST" && url === "/api/login") {
        const u = users.get(body["username"]!);
        if (!u || u.password !== body["password"]) return send(401, { error: "login" });
        const s = randomBytes(8).toString("hex");
        sessions.set(s, u.id);
        return send(200, { ok: true }, { "set-cookie": `sid=${s}; Path=/; HttpOnly` });
      }
      if (!me) return send(401, { error: "auth" });
      if (req.method === "POST" && url === "/api/bankAccounts") {
        const id = `acc${randomBytes(4).toString("hex")}`;
        accounts.set(id, { owner: me, bankName: body["bankName"]! });
        return send(200, { account: { id, bankName: body["bankName"] } });
      }
      const m = /^\/api\/bankAccounts\/([^/]+)$/.exec(url);
      if (req.method === "DELETE" && m) {
        const a = accounts.get(decodeURIComponent(m[1]!));
        if (!a || a.owner !== me) return send(404, { error: "no account" });
        accounts.delete(decodeURIComponent(m[1]!));
        return send(200, { ok: true });
      }
      if (req.method === "GET" && url === "/api/bankAccounts") return send(200, { results: [...accounts.values()].filter((a) => a.owner === me) });
      return send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const GQL: string[] = [];
const web: ClientProfile = { name: "web", headers: { accept: "application/json" }, usage: { kind: "observed" } };

describe("녹화 조각내기", () => {
  it("삭제 요청은 가입·로그인·계좌 생성만 필요로 하고, id는 받아 쓰고 클라이언트 값은 새로 만든다", () => {
    const ix = indexTrace(trace, GQL);
    const r = bestFlow(ix, "http:DELETE /api/bankAccounts/{id}", GQL);
    assert.ok(r.ok);
    assert.deepEqual(r.flow.seqs, [1, 3, 4, 6]);
    const [signup, login, create, del] = r.flow.steps;
    assert.equal(del!.path, "/api/bankAccounts/{{af:c1}}");
    assert.deepEqual(create!.captures, [{ name: "c1", pointer: "/account/id" }]);
    assert.deepEqual(login!.body, { username: "{{af:f1}}", password: "{{af:f2}}" });
    // 가입 본문의 type은 두 가입에 같은 값이라 상수로 둔다
    assert.deepEqual(signup!.body, { username: "{{af:f1}}", password: "{{af:f2}}", type: "user" });
    // 응답에도 나온 클라이언트 값(bankName)은 새로 만들고, 응답에 없던 kind는 그대로 둔다
    assert.deepEqual(create!.body, { bankName: "{{af:f3}}", kind: "checking" });
    assert.deepEqual(r.flow.fresh, { f1: "홍길동", f2: "1234", f3: "Bank9x" });
    assert.deepEqual(r.flow.expectShape, { type: "object", keys: { ok: { type: "boolean" } } });
  });

  it("중복 가입(409) 시험은 상수 판정에 세지 않고, 같은 쿠키로 다시 로그인한 요청과 서버 id의 첫 응답을 쓴다", () => {
    const t: ObservationEntry[] = [
      { seq: 1, method: "POST", path: "/api/users", status: 201, files: [], body: j({ username: "가나다", password: "1111" }), resBody: j({ user: { id: "uAAAAAAA1" } }) },
      { seq: 2, method: "POST", path: "/api/users", status: 409, files: [], body: j({ username: "가나다", password: "1111" }), resBody: j({ error: "exists" }) },
      { seq: 3, method: "POST", path: "/api/login", status: 200, files: [], body: j({ username: "가나다", password: "1111" }), resBody: j({}), cookieOut: ["h1"] },
      { seq: 4, method: "POST", path: "/api/users", status: 201, files: [], cookieIn: ["h1"], body: j({ username: "라마바", password: "2222" }), resBody: j({ user: { id: "uBBBBBBB2" } }) },
      // 같은 쿠키로 B로 다시 로그인한다(서버가 새 쿠키를 주지 않는다)
      { seq: 5, method: "POST", path: "/api/login", status: 200, files: [], cookieIn: ["h1"], body: j({ username: "라마바", password: "2222" }), resBody: j({}) },
      { seq: 6, method: "GET", path: "/api/users", status: 200, files: [], cookieIn: ["h1"], resBody: j({ results: [{ id: "uBBBBBBB2" }, { id: "uAAAAAAA1" }] }) },
      { seq: 7, method: "GET", path: "/api/users/uAAAAAAA1", status: 200, files: [], cookieIn: ["h1"], resBody: j({ id: "uAAAAAAA1" }) },
    ];
    const ix = indexTrace(t, GQL);
    const r = bestFlow(ix, "http:GET /api/users/{id}", GQL);
    assert.ok(r.ok);
    assert.deepEqual(r.flow.seqs, [1, 3, 4, 5, 7]);
    assert.deepEqual(r.flow.steps[0]!.captures, [{ name: "c1", pointer: "/user/id" }]);
    assert.deepEqual(r.flow.steps[3]!.body, { username: "{{af:f3}}", password: "{{af:f4}}" });
    assert.equal(r.flow.fresh["f1"], "가나다");
  });

  it("대상이 쓰는 서버 id를 앞에서 함께 쓴 쓰기 요청(입금 등)도 넣는다", () => {
    const t: ObservationEntry[] = [
      { seq: 1, method: "POST", path: "/api/bankAccounts", status: 200, files: [], body: j({ bankName: "A" }), resBody: j({ account: { id: "accAAAAA1" } }) },
      { seq: 2, method: "POST", path: "/api/bankTransfers", status: 201, files: [], body: j({ bankAccountId: "accAAAAA1", amount: 1 }), resBody: j({ ok: true }) },
      { seq: 3, method: "POST", path: "/api/bankTransfers", status: 400, files: [], body: j({ bankAccountId: "accAAAAA1", amount: -1 }), resBody: j({ error: "x" }) },
      { seq: 4, method: "GET", path: "/api/bankAccounts", status: 200, files: [], resBody: j({ results: [{ id: "accAAAAA1" }] }) },
      { seq: 5, method: "DELETE", path: "/api/bankAccounts/accAAAAA1", status: 400, files: [], resBody: j({ error: "balance" }) },
    ];
    const r = bestFlow(indexTrace(t, GQL), "http:DELETE /api/bankAccounts/{id}", GQL);
    assert.ok(r.ok);
    // 실패한 쓰기(3)와 조회(4)는 넣지 않는다
    assert.deepEqual(r.flow.seqs, [1, 2, 5]);
  });

  it("304뿐인 연산과 녹화에 없는 연산은 이유와 함께 건너뛴다", () => {
    const ix = indexTrace(trace, GQL);
    assert.deepEqual(bestFlow(ix, "http:GET /api/bankAccounts", GQL), { ok: false, reason: "다시 보낼 수 있는 사례가 없다(304뿐)" });
    assert.equal(bestFlow(ix, "http:GET /api/nope", GQL).ok, false);
  });

  it("GraphQL 질의 안의 인라인 id도 받아 쓴다", () => {
    const t: ObservationEntry[] = [
      { seq: 1, method: "POST", path: "/api/bankAccounts", status: 200, files: [], body: j({ bankName: "A" }), resBody: j({ account: { id: "acc8Zq7Lm" } }) },
      { seq: 2, method: "POST", path: "/graphql", status: 200, files: [], body: j({ query: 'mutation { deleteBankAccount(id: "acc8Zq7Lm") }' }), resBody: j({ data: { deleteBankAccount: true } }) },
    ];
    const r = bestFlow(indexTrace(t, ["/graphql"]), "graphql:Mutation.deleteBankAccount", ["/graphql"]);
    assert.ok(r.ok);
    assert.deepEqual(r.flow.steps[1]!.body, { query: 'mutation { deleteBankAccount(id: "{{af:c1}}") }' });
  });
});

describe("런타임", () => {
  const specFor = (op: string): CaseSpec => {
    const r = bestFlow(indexTrace(trace, GQL), op, GQL);
    assert.ok(r.ok);
    return { id: op, operation: op, client: "web", headers: web.headers, fresh: r.flow.fresh, steps: r.flow.steps, ...(r.flow.expectShape ? { expectShape: r.flow.expectShape } : {}) };
  };

  it("생성한 흐름이 실제 서버에서 통과하고, 같은 DB에서 다시 돌려도 충돌하지 않는다", async () => {
    const del = specFor("http:DELETE /api/bankAccounts/{id}");
    assert.deepEqual(await executeCase(del, base), { result: "pass" });
    assert.deepEqual(await executeCase(del, base), { result: "pass" });
    const signup = specFor("http:POST /api/users");
    assert.deepEqual(await executeCase(signup, base), { result: "pass" });
    assert.deepEqual(await executeCase(signup, base), { result: "pass" });
  });

  it("검증 단계가 다르면 fail, 준비 단계가 실패하면 error다", async () => {
    const del = specFor("http:DELETE /api/bankAccounts/{id}");
    const wrong = { ...del, steps: del.steps.map((s, i, a) => (i === a.length - 1 ? { ...s, status: 204 } : s)) };
    assert.equal((await executeCase(wrong, base)).result, "fail");
    const noLogin = { ...del, steps: del.steps.filter((s) => s.path !== "/api/login") };
    const r = await executeCase(noLogin, base);
    assert.equal(r.result, "error");
    assert.match(r.detail!, /준비 단계 2/);
    assert.equal((await executeCase(del, "http://127.0.0.1:9")).result, "error");
  });

  it("새 값은 길이·문자 종류를 지키고, 형태 검사는 녹화에 있던 키만 본다", () => {
    let n = 0;
    const rand = () => ((n = (n + 0.37) % 1), n);
    const v = freshLike("홍길동-010-1234@Ab.c", rand);
    assert.equal(v.length, "홍길동-010-1234@Ab.c".length);
    assert.match(v, /^[가-힣]{3}-\d{3}-\d{4}@[A-Z][a-z]\.[a-z]$/);
    assert.equal(pointerGet({ a: [{ "b/c": 1 }] }, "/a/0/b~1c"), 1);
    const shape = { type: "object" as const, keys: { a: { type: "array" as const, items: { type: "number" as const } }, n: { type: "null" as const } } };
    assert.equal(shapeMismatch(shape, { a: [1], n: "x", extra: true }), undefined);
    assert.match(shapeMismatch(shape, { a: ["1"] })!, /\$\.a\[0\]: number/);
    assert.match(shapeMismatch(shape, { n: null })!, /\$\.a: 없다/);
  });
});

describe("클라이언트와 생성", () => {
  let dir = "";
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "generator-"));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("모바일 소스의 경로 문자열로 쓰는 연산을 정하고, 녹화에 없는 경로는 공백으로 알린다", () => {
    const repo = join(dir, "mobile");
    mkdirSync(join(repo, "lib"), { recursive: true });
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "lib", "api.dart"), "dio.delete('/bankAccounts/$id');\ndio.post<Object>(\n  '/login',\n);\ndio.get('/bankTransfers?x=1');\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "m");
    assert.equal(pathTemplate("/api", "/users/${user.id}/x"), "/api/users/{id}/x");
    const mobile: ClientProfile = { name: "mobile", headers: { "user-agent": "Dart/3.0 (dart:io)" }, usage: { kind: "source-scan", repo, include: ["lib"], prefix: "/api" } };
    const u = clientUsage(mobile, ["http:DELETE /api/bankAccounts/{id}", "http:POST /api/login", "http:POST /api/users"], GQL);
    assert.deepEqual([...u.operations].sort(), ["http:DELETE /api/bankAccounts/{id}", "http:POST /api/login"]);

    const out = traceSliceGenerator.generate({
      operations: ["http:DELETE /api/bankAccounts/{id}", "http:POST /api/users", "http:GET /api/bankAccounts"],
      entries: trace,
      graphqlPaths: GQL,
      clients: [web, mobile],
      mapSha256: "a".repeat(64),
    });
    assert.deepEqual(
      out.cases.map((c) => [c.operation, c.client]),
      [
        ["http:DELETE /api/bankAccounts/{id}", "web"],
        ["http:DELETE /api/bankAccounts/{id}", "mobile"],
        ["http:POST /api/users", "web"],
      ],
    );
    assert.ok(out.skipped.some((s) => s.operation === "http:GET /api/bankAccounts"));
    assert.ok(out.gaps.some((g) => g.client === "mobile" && g.target === "/api/bankTransfers"));
    // 결정적이다
    const again = traceSliceGenerator.generate({ operations: ["http:DELETE /api/bankAccounts/{id}"], entries: trace, graphqlPaths: GQL, clients: [web], mapSha256: "a".repeat(64) });
    assert.equal(again.cases[0]!.text, out.cases[0]!.text);
    assert.equal(clientOfPath(out.cases[1]!.path), "mobile");
    assert.throws(() => clientUsage({ ...web, headers: { Cookie: "x" } }, [], GQL), /인증정보/);
  });

  it("기계 검사는 정의되지 않은 값, 빠진 단언, 비밀값 형태를 막는다", () => {
    const spec: CaseSpec = { id: "x", operation: "x", client: "web", headers: {}, fresh: {}, steps: [{ method: "GET", path: "/a/{{af:c9}}", status: 200 }] };
    const text = renderCase(spec, "b".repeat(64)).text;
    const issues = lintCase(spec, text + "\neyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.x", true);
    assert.ok(issues.some((i) => i.includes("c9")));
    assert.ok(issues.some((i) => i.includes("형태 단언")));
    assert.ok(issues.some((i) => i.includes("JWT")));
  });

  it("산출 저장소에 쓰고 커밋하며, 같은 케이스는 다시 쓰지 않는다", () => {
    const outDir = join(dir, "outputs");
    const out = traceSliceGenerator.generate({ operations: ["http:POST /api/users"], entries: trace, graphqlPaths: GQL, clients: [web], mapSha256: "a".repeat(64) });
    prepareOutputs(outDir);
    const w1 = writeCases(outDir, out.cases);
    assert.equal(w1.written.length, 1);
    assert.ok(commitOutputs(outDir, "first"));
    prepareOutputs(outDir);
    const w2 = writeCases(outDir, out.cases);
    assert.deepEqual(w2, { written: [], existing: w1.written });
    assert.equal(commitOutputs(outDir, "none"), undefined);
    assert.ok(existsSync(join(outDir, "_factory", "runtime.ts")));
    assert.match(readFileSync(join(outDir, w1.written[0]!), "utf8"), /^\/\/ 공장 생성 파일/);
  });

  it("생성한 파일을 node --test로 실행하면 결과 줄을 남긴다", async () => {
    const outDir = join(dir, "outputs-run");
    const out = traceSliceGenerator.generate({ operations: ["http:DELETE /api/bankAccounts/{id}"], entries: trace, graphqlPaths: GQL, clients: [web], mapSha256: "a".repeat(64) });
    prepareOutputs(outDir);
    const { written } = writeCases(outDir, out.cases);
    const results = join(outDir, "results.jsonl");
    // 바깥 node --test의 보고 연결(NODE_TEST_CONTEXT)을 물려주면 자식이 결과를 바깥으로 보낸다
    const { NODE_TEST_CONTEXT: _ctx, ...env } = process.env;
    // 가짜 서버가 이 프로세스에 있으므로 동기 실행(execFileSync)을 쓰면 서로 기다린다
    await promisify(execFile)(process.execPath, ["--test", ...written], { cwd: outDir, env: { ...env, FACTORY_BASE_URL: base, FACTORY_RESULTS: results } });
    const lines = readFileSync(results, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { file: string; result: string });
    assert.deepEqual(lines.map((l) => [l.file, l.result]), [[written[0], "pass"]]);
  });
});
