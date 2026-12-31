// 격리 실행기 (D2). 원본 설명: docs/design/runtime-observation.md
// 대상 커밋을 임시 폴더에 꺼내고, 공장이 만든 Compose 구성으로 띄운 뒤 끝나면 모두 지운다.
// - 대상 저장소에는 쓰지 않는다. 임시 색인 파일(GIT_INDEX_FILE)로 read-tree·checkout-index만 쓴다.
// - DB는 tmpfs에 둔다. 호스트 포트를 열지 않는다(E2E 컨테이너가 앱 컨테이너의 네트워크를 공유한다).
// - 비밀값은 실행마다 무작위로 만들고, 기록하지 않는다.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 대상별 실행 프로필. 공장 저장소의 profiles/에 둔다. 비밀값은 넣지 않는다. */
export interface RunProfile {
  name: string;
  /** 앱 이미지를 만들 Dockerfile(대상 저장소 상대 경로). */
  dockerfile: string;
  /** 앱 컨테이너 안에서 소스가 놓이는 경로. 녹화기가 파일 경로에서 떼어 낸다. */
  appRoot: string;
  db: { image: string; env: Record<string, string>; ready: string };
  /** 앱 컨테이너 공통 환경 변수. */
  env: Record<string, string>;
  /** 실행마다 무작위로 만들 비밀값 이름. */
  secrets: string[];
  /** 앱을 띄우기 전 준비 명령(마이그레이션 등). */
  prepare: string[];
  /** 앞단(웹). {recorderPort}를 녹화기 포트로 바꾼다. */
  web: { cwd: string; command: string; env: Record<string, string> };
  /** API 서버. {inspect}는 inspector 옵션, {apiPort}는 API 포트로 바꾼다. */
  api: { cwd: string; command: string; env: Record<string, string> };
  ports: { api: number; recorder: number; inspect: number };
  /** 앱 준비 확인 URL(앱 컨테이너 안에서). */
  health: string;
  /** 녹화기가 본문을 기록할 경로 접두어(GraphQL 등). */
  bodyPaths: string[];
  e2e: { image: string; install: string; command: string; env: Record<string, string> };
  /** 녹화기가 블랙박스 생성용 주고받은 내용(본문·쿼리·쿠키 해시)도 기록한다(REQ-0005). */
  recordExchange?: boolean;
  /** 생성한 블랙박스 케이스를 실행할 컨테이너. baseUrl은 앱 컨테이너 안에서 본 앞단 주소다. */
  cases?: { image: string; baseUrl: string };
}

/** 앱 옆에서 앱의 네트워크를 공유하며 도는 컨테이너(E2E 또는 케이스 실행). */
export interface ClientService {
  image: string;
  workingDir: string;
  volumes: string[];
  environment: Record<string, string>;
  command: string[];
}

export interface RunResult {
  exitCode: number;
  /** 녹화 결과(JSONL) 파일. outDir 안에 있다. */
  observations: string;
  /** compose 로그 요약 파일. */
  log: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const RECORDER = resolve(here, "../observer-node/recorder.mjs");

export function loadProfile(path: string): RunProfile {
  return JSON.parse(readFileSync(path, "utf8")) as RunProfile;
}

/** 대상 커밋의 파일을 dir에 꺼낸다. 대상 저장소의 색인·작업 트리는 건드리지 않는다. */
export function exportRevision(repo: string, rev: string, dir: string): void {
  if (rev.startsWith("-")) throw new Error(`잘못된 리비전: ${rev}`);
  const index = join(dir, "..", `index-${randomBytes(4).toString("hex")}`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "core.autocrlf=false", "-c", "core.eol=lf", ...args], { env, stdio: "pipe" });
  try {
    git("read-tree", "--end-of-options", rev);
    git("checkout-index", "-a", "-f", `--prefix=${dir.replaceAll("\\", "/")}/`);
  } finally {
    rmSync(index, { force: true });
  }
}

const fill = (s: string, vars: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));

const shq = (s: string) => `'${s.replaceAll("'", `'"'"'`)}'`;

function envPrefix(env: Record<string, string>, vars: Record<string, string | number>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${shq(fill(v, vars))}`)
    .join(" ");
}

/** 앱 컨테이너 시작 스크립트. 준비 → 웹(백그라운드) → 녹화기(백그라운드) → API(앞) 순서다. */
export function startScript(p: RunProfile): string {
  const vars = { apiPort: p.ports.api, recorderPort: p.ports.recorder, inspect: `--inspect=127.0.0.1:${p.ports.inspect}` };
  const root = p.appRoot.replace(/\/$/, "");
  return [
    "#!/bin/sh",
    "set -e",
    `cd ${shq(root)}`,
    ...p.prepare.map((c) => fill(c, vars)),
    `(cd ${shq(`${root}/${p.web.cwd}`)} && env ${envPrefix(p.web.env, vars)} ${fill(p.web.command, vars)}) &`,
    `env RECORDER_LISTEN=${p.ports.recorder} RECORDER_UPSTREAM=http://127.0.0.1:${p.ports.api} ` +
      `RECORDER_INSPECT=http://127.0.0.1:${p.ports.inspect} RECORDER_OUT=/out/observations.jsonl ` +
      `RECORDER_ROOT=${shq(`${root}/`)} RECORDER_BODY_PATHS=${shq(p.bodyPaths.join(","))} ` +
      `RECORDER_EXCHANGE=${p.recordExchange ? "1" : "0"} node /factory/recorder.mjs &`,
    `cd ${shq(`${root}/${p.api.cwd}`)}`,
    `exec env ${envPrefix(p.api.env, vars)} ${fill(p.api.command, vars)}`,
    "",
  ].join("\n");
}

/** 공장이 소유하는 Compose 구성(JSON은 YAML이므로 그대로 쓴다). */
export function e2eService(p: RunProfile, workDir: string): ClientService {
  return {
    image: p.e2e.image,
    workingDir: "/work",
    volumes: [`${workDir}:/work`],
    environment: p.e2e.env,
    command: ["sh", "-c", `${p.e2e.install} && ${p.e2e.command}`],
  };
}

export function composeFile(
  p: RunProfile,
  opts: { factoryDir: string; outDir: string; workDir: string; secrets: Record<string, string>; client?: ClientService },
) {
  const client = opts.client ?? e2eService(p, opts.workDir);
  const dbUrlVars = { ...p.db.env };
  return {
    services: {
      db: {
        image: p.db.image,
        environment: dbUrlVars,
        tmpfs: ["/var/lib/postgresql/data"],
        healthcheck: { test: ["CMD-SHELL", p.db.ready], interval: "2s", timeout: "3s", retries: 30 },
      },
      app: {
        build: { context: opts.workDir, dockerfile: p.dockerfile },
        image: `api-factory-target-${p.name}:latest`,
        environment: { ...p.env, ...opts.secrets },
        volumes: [`${opts.factoryDir}:/factory:ro`, `${opts.outDir}:/out`],
        depends_on: { db: { condition: "service_healthy" } },
        command: ["sh", "/factory/start.sh"],
        healthcheck: {
          // 인증 전 401 같은 응답도 "떠 있음"으로 본다. 5xx(앞단 프록시의 502 등)와 연결 실패만 준비 전이다.
          test: [
            "CMD",
            "node",
            "-e",
            `fetch(${JSON.stringify(p.health)},{headers:{"x-factory-health":"1"}}).then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))`,
          ],
          interval: "5s",
          timeout: "5s",
          retries: 60,
          start_period: "20s",
        },
      },
      client: {
        image: client.image,
        network_mode: "service:app",
        depends_on: { app: { condition: "service_healthy" } },
        working_dir: client.workingDir,
        volumes: client.volumes,
        environment: client.environment,
        command: client.command,
      },
    },
  };
}

function compose(project: string, file: string, args: string[], logFile: string): Promise<number> {
  return new Promise((resolveRun) => {
    const child = spawn("docker", ["compose", "-p", project, "-f", file, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    const onData = (b: Buffer) => writeFileSync(logFile, b, { flag: "a" });
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("close", (code) => resolveRun(code ?? 1));
  });
}

/**
 * 대상 커밋을 격리 실행하고 앱 옆에서 client 컨테이너를 돌린다. client가 끝나면 컨테이너·볼륨·임시 폴더를 지운다.
 * 종료 코드는 client 컨테이너의 것이다. outDir에 observations.jsonl(녹화)과 compose.log가 남는다.
 */
export async function runIsolated(
  repo: string,
  rev: string,
  profile: RunProfile,
  outDir: string,
  client?: (workDir: string) => ClientService,
): Promise<RunResult> {
  mkdirSync(outDir, { recursive: true });
  const base = mkdtempSync(join(tmpdir(), "api-factory-run-"));
  const workDir = join(base, "src");
  const factoryDir = join(base, "factory");
  mkdirSync(workDir);
  mkdirSync(factoryDir);
  const log = join(outDir, "compose.log");
  const project = `af-${profile.name.replace(/[^a-z0-9]/g, "").slice(0, 20)}-${randomBytes(3).toString("hex")}`;
  const file = join(factoryDir, "compose.json");
  try {
    exportRevision(repo, rev, workDir);
    writeFileSync(join(factoryDir, "start.sh"), startScript(profile).replaceAll("\r\n", "\n"));
    copyFileSync(RECORDER, join(factoryDir, "recorder.mjs"));
    const secrets = Object.fromEntries(profile.secrets.map((k) => [k, randomBytes(32).toString("hex")]));
    const posix = (p: string) => p.replaceAll("\\", "/");
    const spec = composeFile(profile, {
      factoryDir: posix(factoryDir),
      outDir: posix(resolve(outDir)),
      workDir: posix(workDir),
      secrets,
      ...(client ? { client: client(posix(workDir)) } : {}),
    });
    writeFileSync(file, JSON.stringify(spec, null, 2));
    const exitCode = await compose(project, file, ["up", "--build", "--abort-on-container-exit", "--exit-code-from", "client"], log);
    return { exitCode, observations: join(outDir, "observations.jsonl"), log };
  } finally {
    await compose(project, file, ["down", "-v", "--remove-orphans"], log);
    rmSync(base, { recursive: true, force: true });
  }
}

/** 대상 커밋을 격리 실행하고 대상 E2E를 돌리며 녹화한다(D2·D15). */
export function runObserved(repo: string, rev: string, profile: RunProfile, outDir: string): Promise<RunResult> {
  return runIsolated(repo, rev, profile, outDir);
}

/**
 * 산출 저장소의 블랙박스 케이스를 격리 환경에서 실행한다(REQ-0005, D2).
 * 케이스 런타임이 outDir/case-results.jsonl에 케이스마다 결과 한 줄을 남긴다. 산출 저장소는 읽기 전용으로 마운트한다.
 */
export function runCases(repo: string, rev: string, profile: RunProfile, outputsDir: string, files: readonly string[], outDir: string): Promise<RunResult> {
  const c = profile.cases;
  if (!c) throw new Error(`프로필 ${profile.name}에 cases(실행 이미지·주소)가 없다`);
  if (!files.length) throw new Error("실행할 케이스가 없다");
  for (const f of files) if (f.startsWith("/") || f.includes("..") || /^[A-Za-z]:/.test(f)) throw new Error(`케이스 경로는 산출 저장소 상대 경로여야 한다: ${f}`);
  const posix = (p: string) => p.replaceAll("\\", "/");
  return runIsolated(repo, rev, profile, outDir, () => ({
    image: c.image,
    workingDir: "/cases",
    volumes: [`${posix(resolve(outputsDir))}:/cases:ro`, `${posix(resolve(outDir))}:/results`],
    environment: { FACTORY_BASE_URL: c.baseUrl, FACTORY_RESULTS: "/results/case-results.jsonl" },
    command: ["node", "--test", "--test-concurrency=1", ...files],
  }));
}
