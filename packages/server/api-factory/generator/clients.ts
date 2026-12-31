// 클라이언트(Web·Mobile)별로 어떤 연산을 쓰는지 정한다(D16). 원본 설명: docs/design/blackbox-generation.md 4절
// - observed: 녹화한 연산 전부. 대상 E2E가 이 클라이언트(Web)를 구동했다는 뜻이다.
// - source-scan: 클라이언트 소스의 경로 문자열을 Git 객체에서 읽는다(체크아웃하지 않는다, 읽기 전용).
//   메서드는 모르므로 같은 경로의 연산은 모두 쓴다고 본다(과대 쪽).
import { execFileSync } from "node:child_process";

export interface ClientProfile {
  name: string;
  /** 이 클라이언트가 보내는 머리글(Accept, User-Agent 등). 쿠키·인증 머리글은 넣지 않는다. */
  headers: Record<string, string>;
  usage:
    | { kind: "observed" }
    | {
        kind: "source-scan";
        /** 클라이언트 저장소 경로(공장 작업 폴더 기준 상대 경로 또는 절대 경로). */
        repo: string;
        rev?: string;
        /** 읽을 파일 경로(Git pathspec). */
        include: string[];
        /** 소스의 경로 앞에 붙는 API 기준 경로(예: /api). */
        prefix: string;
      };
}

export interface ClientUsage {
  client: ClientProfile;
  operations: Set<string>;
  /** source-scan에서 읽은 경로 틀. */
  scanned: string[];
}

const CRED = /^(cookie|authorization|proxy-authorization|x-api-key)$/i;

export function checkClient(c: ClientProfile): void {
  if (!/^[a-z][a-z0-9-]*$/.test(c.name)) throw new Error(`클라이언트 이름은 소문자·숫자·-만 쓴다: ${c.name}`);
  for (const h of Object.keys(c.headers)) if (CRED.test(h)) throw new Error(`클라이언트 ${c.name}의 머리글에 인증정보(${h})를 두지 않는다`);
}

/** 소스의 경로 문자열을 연산 경로 틀로 바꾼다. $x, ${...}가 든 조각은 {id}다. */
export function pathTemplate(prefix: string, literal: string): string {
  const [p = ""] = literal.split("?");
  const segs = `${prefix}/${p}`.split("/").filter(Boolean).map((s) => (s.includes("$") ? "{id}" : s));
  return "/" + segs.join("/");
}

export function scanLiterals(repo: string, rev: string, include: readonly string[]): string[] {
  if (rev.startsWith("-")) throw new Error(`잘못된 리비전: ${rev}`);
  let out = "";
  try {
    out = execFileSync("git", ["-C", repo, "grep", "-h", "-o", "-I", "-E", "['\"]/[^'\"[:space:]]*['\"]", rev, "--", ...include], {
      encoding: "utf8",
      maxBuffer: 1 << 26,
    });
  } catch (e) {
    if ((e as { status?: number }).status === 1) return []; // 일치 없음
    throw e;
  }
  return [...new Set(out.split("\n").map((l) => l.trim().slice(1, -1)).filter((l) => l.startsWith("/")))].sort();
}

export function clientUsage(c: ClientProfile, observedOps: readonly string[], graphqlPaths: readonly string[]): ClientUsage {
  checkClient(c);
  if (c.usage.kind === "observed") return { client: c, operations: new Set(observedOps), scanned: [] };
  const templates = [...new Set(scanLiterals(c.usage.repo, c.usage.rev ?? "HEAD", c.usage.include).map((l) => pathTemplate(c.usage.kind === "source-scan" ? c.usage.prefix : "", l)))].sort();
  const set = new Set(templates);
  const ops = new Set<string>();
  for (const op of observedOps) {
    if (op.startsWith("graphql:")) {
      if (graphqlPaths.some((g) => set.has(g))) ops.add(op);
      continue;
    }
    const m = /^http:[A-Z]+ (.*)$/.exec(op);
    if (m && set.has(m[1]!)) ops.add(op);
  }
  return { client: c, operations: ops, scanned: templates };
}
