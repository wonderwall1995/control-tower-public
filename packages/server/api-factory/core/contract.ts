// 영향 분석 엔진 입출력 계약. 원본 설명: docs/design/impact-engine-contract.md
// 바꾸면 CONTRACT_VERSION을 올리고 문서에 기록한다.

export const CONTRACT_VERSION = "0.2";

export interface Trigger {
  kind: "merge" | "push" | "manual";
  prNumber?: number;
  title?: string;
}

export interface ImpactRequest {
  /** 대상 저장소 로컬 경로. 엔진은 읽기만 한다. */
  repo: string;
  /** 비교 기준 커밋(머지 직전 기본 브랜치). */
  base: string;
  /** 머지 커밋. */
  head: string;
  /** 참조 기록(D8)에 남길 출처. 엔진 판단에는 쓰지 않는다. */
  trigger?: Trigger;
}

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export type FileRole =
  | "operation-definition"
  | "reachable-source"
  | "schema"
  | "test"
  | "test-harness"
  | "config"
  | "doc"
  | "generated"
  | "ignored"
  | "unknown";

export interface ChangedFile {
  path: string;
  /** renamed일 때 이전 경로. */
  previousPath?: string;
  status: FileStatus;
  role: FileRole;
}

/** 예: "graphql:Mutation.createOrder", "http:POST /orders/{id}" */
export type OperationId = string;

export type OperationChange = "added" | "removed" | "signature-changed" | "behavior-may-change";
export type OperationNature = "db-write" | "db-read" | "external" | "pure" | "unknown";

export interface Evidence {
  /** observed-execution(0.2): 실행 관측에서 이 연산을 처리하는 동안 변경 파일이 실행됐다. */
  kind: "schema-diff" | "definition-changed" | "reaches-changed-file" | "harness-changed" | "observed-execution";
  /** 변경 파일 → … → 연산 정의 파일. 실제로 따라간 경로. */
  path: string[];
}

export interface ImpactedOperation {
  id: OperationId;
  change: OperationChange;
  nature: OperationNature;
  /** 최소 1개. 근거 없는 연산은 출력하지 않는다. */
  evidence: Evidence[];
}

export interface AffectedTest {
  path: string;
  via: "operation" | "direct-import" | "harness";
}

export interface Unresolved {
  kind: "unclassified-file" | "dynamic-operation-name" | "unparsable-source" | "adapter-missing";
  path: string;
  detail: string;
}

export interface ImpactReport {
  contractVersion: typeof CONTRACT_VERSION;
  engine: { version: string; adapters: { name: string; version: string }[] };
  input: { repo: string; base: string; head: string; trigger?: Trigger };
  changedFiles: ChangedFile[];
  operations: ImpactedOperation[];
  affectedTests: AffectedTest[];
  unresolved: Unresolved[];
  summary: {
    changedFiles: number;
    operations: number;
    added: number;
    removed: number;
    changed: number;
    affectedTests: number;
    unresolved: number;
  };
}
