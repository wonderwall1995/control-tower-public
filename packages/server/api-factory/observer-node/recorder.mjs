// 실행 관측 녹화기 (Node 런타임용). 원본 설명: docs/design/runtime-observation.md
// 대상 컨테이너 안에서 공장이 읽기 전용으로 마운트해 실행한다. 의존성이 없다(Node 22 이상의 전역 WebSocket·fetch 사용).
//
// 하는 일: 앞단(예: Vite 프록시)과 API 서버 사이에 끼어 요청을 한 번에 하나씩 넘긴다.
// 요청마다 inspector의 정밀 커버리지(Profiler.takePreciseCoverage)를 받아 "그 요청 동안 실행된 소스 파일"을 기록한다.
// 스트리밍 응답(text/event-stream)은 머리글을 받은 시점에서 기록을 닫고, 줄 세우기에서 뺀다.
//
// 환경 변수:
//   RECORDER_LISTEN    녹화기가 들을 포트
//   RECORDER_UPSTREAM  API 서버 주소 (예: http://127.0.0.1:7202)
//   RECORDER_INSPECT   inspector 주소 (예: http://127.0.0.1:9229)
//   RECORDER_OUT       기록 파일(JSONL) 경로
//   RECORDER_ROOT      소스 경로에서 떼어 낼 앞부분 (예: /app/)
//   RECORDER_BODY_PATHS  본문을 함께 기록할 경로 접두어(쉼표 구분, 예: /api/graphql). 그 밖의 본문은 기록하지 않는다
//   RECORDER_EXCHANGE  "1"이면 블랙박스 생성용으로 주고받은 내용도 기록한다(REQ-0005, D15·D17):
//                      쿼리, JSON 요청·응답 본문(64KB까지), 쿠키 쌍의 해시(실행마다 무작위 소금. 쿠키 값은 남기지 않는다)
import { createHmac, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import http from "node:http";

const LISTEN = Number(process.env.RECORDER_LISTEN);
const UPSTREAM = new URL(process.env.RECORDER_UPSTREAM);
const INSPECT = process.env.RECORDER_INSPECT;
const OUT = process.env.RECORDER_OUT;
const ROOT = process.env.RECORDER_ROOT ?? "/app/";
const BODY_PATHS = (process.env.RECORDER_BODY_PATHS ?? "").split(",").filter(Boolean);
const MAX_BODY = 64 * 1024;
const EXCHANGE = process.env.RECORDER_EXCHANGE === "1";
const SALT = randomBytes(16);
const cookieHash = (pair) => createHmac("sha256", SALT).update(pair.trim()).digest("hex").slice(0, 16);
const isJson = (type) => /\bjson\b/i.test(String(type ?? ""));
/** Cookie 머리글의 각 name=value 쌍 해시. */
const cookiesIn = (h) => (h ? String(h).split(";").map((s) => s.trim()).filter((s) => s.includes("=")).map(cookieHash) : []);
/** Set-Cookie 머리글마다 첫 name=value 쌍 해시. 지우는 쿠키(빈 값)는 뺀다. */
const cookiesOut = (h) =>
  (Array.isArray(h) ? h : h ? [h] : [])
    .map((s) => String(s).split(";")[0].trim())
    .filter((s) => /^[^=]+=.+$/.test(s))
    .map(cookieHash);

const log = (...a) => console.log("[recorder]", ...a);

// ── inspector 연결 ──────────────────────────────────────
let ws;
let nextId = 1;
const pending = new Map();

function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`inspector 응답 없음: ${method}`));
    }, 30_000).unref();
  });
}

async function connectInspector() {
  for (let i = 0; ; i++) {
    try {
      const list = await (await fetch(`${INSPECT}/json/list`)).json();
      const url = list[0]?.webSocketDebuggerUrl;
      if (!url) throw new Error("대상 없음");
      ws = new WebSocket(url);
      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = () => reject(new Error("WebSocket 연결 실패"));
      });
      ws.onmessage = (ev) => {
        const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
        const p = msg.id !== undefined && pending.get(msg.id);
        if (!p) return;
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      };
      ws.onclose = () => log("inspector 연결이 끊겼다");
      await send("Profiler.enable");
      await send("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
      log("inspector 연결, 정밀 커버리지 시작");
      return;
    } catch (e) {
      if (i % 10 === 0) log(`inspector 기다리는 중: ${e.message}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

/** 지난 호출 이후 실행된 함수가 있는 소스 파일. callCount 모드라 호출할 때마다 횟수가 0으로 돌아간다. */
async function takeFiles() {
  const { result } = await send("Profiler.takePreciseCoverage");
  const files = new Set();
  for (const script of result) {
    const url = script.url;
    if (!url || url.startsWith("node:") || url.includes("/node_modules/")) continue;
    if (!script.functions.some((f) => f.ranges[0]?.count > 0)) continue;
    let path = url.replace(/^file:\/\//, "");
    if (path.startsWith(ROOT)) path = path.slice(ROOT.length);
    files.add(path);
  }
  return [...files].sort();
}

// ── 한 번에 하나씩 ─────────────────────────────────────
let chain = Promise.resolve();
const serial = (fn) => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
};

let seq = 0;
function record(entry) {
  appendFileSync(OUT, JSON.stringify(entry) + "\n");
}

function forward(req, res, body) {
  return new Promise((resolve) => {
    const up = http.request(
      { host: UPSTREAM.hostname, port: UPSTREAM.port, method: req.method, path: req.url, headers: req.headers },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        const streaming = String(upRes.headers["content-type"] ?? "").includes("text/event-stream");
        if (streaming) {
          upRes.pipe(res);
          resolve({ status: upRes.statusCode, streaming: true });
          return;
        }
        const keep = EXCHANGE && isJson(upRes.headers["content-type"]);
        const chunks = [];
        let size = 0;
        upRes.on("data", (c) => {
          res.write(c);
          if (keep && size <= MAX_BODY) (chunks.push(c), (size += c.length));
        });
        upRes.on("end", () => {
          res.end();
          const out = { status: upRes.statusCode, streaming: false, setCookie: upRes.headers["set-cookie"] };
          // 압축된 응답은 본문을 읽을 수 없어 기록하지 않는다
          if (keep && size <= MAX_BODY && !upRes.headers["content-encoding"]) out.resBody = Buffer.concat(chunks).toString("utf8");
          resolve(out);
        });
      },
    );
    up.on("error", (e) => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
      resolve({ status: 502, streaming: false, error: e.message });
    });
    up.end(body);
  });
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    // 공장의 준비 확인 요청은 기록하지 않고 넘긴다
    if (req.headers["x-factory-health"]) {
      forward(req, res, body);
      return;
    }
    serial(async () => {
      const id = ++seq;
      const before = await takeFiles(); // 요청 사이의 배경 실행(타이머 등)을 비운다
      const started = Date.now();
      const r = await forward(req, res, body);
      const files = await takeFiles();
      const [path, query] = (req.url ?? "/").split(/\?(.*)/s);
      const entry = { seq: id, method: req.method, path, status: r.status, ms: Date.now() - started, files, idleFiles: before.length };
      if (r.streaming) entry.streaming = true;
      if (r.error) entry.error = r.error;
      const jsonBody = EXCHANGE && isJson(req.headers["content-type"]);
      if ((jsonBody || BODY_PATHS.some((p) => path.startsWith(p))) && body.length && body.length <= MAX_BODY) {
        entry.body = body.toString("utf8");
      }
      if (EXCHANGE) {
        if (query) entry.query = query;
        if (r.resBody !== undefined) entry.resBody = r.resBody;
        const cin = cookiesIn(req.headers.cookie);
        const cout = cookiesOut(r.setCookie);
        if (cin.length) entry.cookieIn = cin;
        if (cout.length) entry.cookieOut = cout;
      }
      record(entry);
    }).catch((e) => {
      log(`기록 실패: ${e.message}`);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });
});

await connectInspector();
server.listen(LISTEN, () => log(`listen ${LISTEN} → ${UPSTREAM.href}`));
