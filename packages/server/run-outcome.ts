// How a feature handler tells the run recorder what really happened (REQ-0023 review): an HTTP 200 can still be a failure
// (Key-tagger `ok:false`, a failed API Factory analysis), and a preview is not a run at all. The recorder only stores.
import type { ServerResponse } from 'node:http';

export type RunOutcome = { record: false } | { status: 'succeeded' | 'failed' | 'canceled'; message?: string; summary?: Record<string, unknown> };
const outcomes = new WeakMap<ServerResponse, RunOutcome>();
export function reportRun(res: ServerResponse, outcome: RunOutcome): void { outcomes.set(res, outcome); }
export function reportedRun(res: ServerResponse): RunOutcome | undefined { return outcomes.get(res); }
/** Which requests of one feature are runs: its kind name, or null. `route` is the path after /api/<feature>. */
export type RunKind = (method: string, route: string) => string | null;
