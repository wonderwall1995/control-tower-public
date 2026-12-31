// Doctor (REQ-0028): one read-only look at what control-tower can use now. Fixes happen in Settings; Doctor only checks.
/** ok: works · warn: works with a caveat · fail: checked and broken · unset: not configured · unknown: not checked here. */
export const doctorStates = ['ok', 'warn', 'fail', 'unset', 'unknown'] as const;
export type DoctorState = typeof doctorStates[number];
/** Product checks wait for target products (REQ-0029). */
export type DoctorScope = 'system' | 'feature';
export type DoctorItem = {
  id: string; scope: DoctorScope; label: string; state: DoctorState;
  /** What was looked at, e.g. "select 1 to the CT DB". */
  range: string;
  /** Result or failure reason. Never a secret. */
  detail: string;
  /** Features that stop or degrade when this is not ok. */
  affects: string[];
  fix?: string;
  /** Settings tab to open for the fix. */
  settings?: string;
  checkedAt: string;
};
export type DoctorReport = { checkedAt: string; items: DoctorItem[] };
