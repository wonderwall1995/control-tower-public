import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const RECORDER = join(dirname(fileURLToPath(import.meta.url)), "recorder.mjs");

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

// --inspect opens the inspector before the script binds its HTTP port, so the recorder can be ready first.
// Wait until the upstream really accepts connections, or the first request races it and gets an empty 502.
const waitPort = async (port: number) => {
  for (let i = 0; i < 200; i++) {
    const open = await new Promise<boolean>((resolve) => {
      const c = net.connect(port, "127.0.0.1", () => (c.end(), resolve(true)));
      c.on("error", () => resolve(false));
    });
    if (open) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("업스트림이 뜨지 않았다");
};

const UPSTREAM = `
import http from "node:http";
http.createServer((req, res) => {
  if (req.url.startsWith("/text")) { res.setHeader("content-type", "text/plain"); return res.end("hi"); }
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("set-cookie", ["sid=abc; Path=/", "gone=; Max-Age=0"]);
  res.end(JSON.stringify({ ok: true, id: "acc8Zq7Lm" }));
}).listen(Number(process.env.UP_PORT), "127.0.0.1");
`;

describe("녹화기의 주고받은 내용 기록 (RECORDER_EXCHANGE)", () => {
  const procs: ChildProcess[] = [];
  const dir = mkdtempSync(join(tmpdir(), "recorder-"));
  after(() => {
    for (const p of procs) p.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  it("JSON 요청·응답 본문, 쿼리, 쿠키 해시를 남기고 쿠키 값은 남기지 않는다", async () => {
    const [up, inspect, listen] = [await freePort(), await freePort(), await freePort()];
    const out = join(dir, "obs.jsonl");
    procs.push(spawn(process.execPath, [`--inspect=127.0.0.1:${inspect}`, "--input-type=module", "-e", UPSTREAM], { env: { ...process.env, UP_PORT: String(up) }, stdio: "ignore" }));
    const rec = spawn(process.execPath, [RECORDER], {
      env: {
        ...process.env,
        RECORDER_LISTEN: String(listen),
        RECORDER_UPSTREAM: `http://127.0.0.1:${up}`,
        RECORDER_INSPECT: `http://127.0.0.1:${inspect}`,
        RECORDER_OUT: out,
        RECORDER_EXCHANGE: "1",
      },
      stdio: ["ignore", "pipe", "ignore"],
    });
    procs.push(rec);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("녹화기가 뜨지 않았다")), 20_000);
      rec.stdout!.on("data", (b: Buffer) => {
        if (b.toString().includes("listen")) (clearTimeout(t), resolve());
      });
    });
    await waitPort(up);
    const base = `http://127.0.0.1:${listen}`;
    const r1 = await fetch(`${base}/api/x?q=1`, { method: "POST", headers: { "content-type": "application/json", cookie: "sid=old; other=v" }, body: JSON.stringify({ a: "b" }) });
    assert.deepEqual(await r1.json(), { ok: true, id: "acc8Zq7Lm" });
    await (await fetch(`${base}/text`)).text();

    // 기록은 응답을 넘긴 뒤 커버리지를 받고 나서 쓴다
    const lines = async () => {
      for (let i = 0; i < 100; i++) {
        const got = existsSync(out) ? readFileSync(out, "utf8").trim().split("\n").filter(Boolean) : [];
        if (got.length >= 2) return got;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("기록이 두 줄이 되지 않았다");
    };
    const rows = (await lines()).map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.equal(rows.length, 2);
    const [x, text] = rows;
    assert.equal(x!["path"], "/api/x");
    assert.equal(x!["query"], "q=1");
    assert.equal(x!["body"], JSON.stringify({ a: "b" }));
    assert.equal(x!["resBody"], JSON.stringify({ ok: true, id: "acc8Zq7Lm" }));
    assert.equal((x!["cookieIn"] as string[]).length, 2);
    // 지우는 쿠키(빈 값)는 빼고 하나만
    assert.equal((x!["cookieOut"] as string[]).length, 1);
    assert.doesNotMatch(readFileSync(out, "utf8"), /sid=|abc|old/);
    // JSON이 아닌 응답은 본문을 남기지 않는다
    assert.equal(text!["resBody"], undefined);
  });
});
