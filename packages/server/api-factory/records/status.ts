// 상태 모델과 허용 전이. 원본 설명: docs/design/records-db.md 4절 (D4·D8)

export type CaseStatus =
  | "generated"
  | "passed"
  | "pending-review"
  | "pinned"
  | "bug"
  | "retired"
  | "superseded";

export type Actor = "factory" | "user";
export type ExecutionResult = "pass" | "fail" | "error";

const FACTORY: Readonly<Record<CaseStatus, readonly CaseStatus[]>> = {
  generated: ["passed", "pending-review"],
  passed: ["pending-review"],
  pinned: ["pending-review"],
  bug: ["pending-review"],
  "pending-review": ["passed"],
  retired: [],
  superseded: [],
};

const TERMINAL: readonly CaseStatus[] = ["retired", "superseded"];

/** 판정 상태는 사용자만 정한다. */
export const USER_ONLY: readonly CaseStatus[] = ["pinned", "bug", "retired", "superseded"];

export function isTerminal(s: CaseStatus): boolean {
  return TERMINAL.includes(s);
}

export function canTransition(actor: Actor, from: CaseStatus, to: CaseStatus): boolean {
  if (from === to) return false;
  if (actor === "factory") return FACTORY[from].includes(to);
  if (isTerminal(from)) return false;
  if (to === "retired" || to === "superseded") return true;
  return from === "pending-review" && (to === "pinned" || to === "bug");
}

/** 실행 결과에 따른 공장 자동 분류. 해당 없으면 undefined(결과만 기록). */
export function autoClassify(from: CaseStatus, result: ExecutionResult): CaseStatus | undefined {
  const to: CaseStatus = result === "pass" ? "passed" : "pending-review";
  return canTransition("factory", from, to) ? to : undefined;
}
