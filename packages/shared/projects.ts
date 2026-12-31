// Collector output shared by the server API and the web UI.
export type Task = { number: number; title: string; status: string };
export type Verification = { time: string | null; head: string | null; checks: { name: string; result: string }[] };
export type Project = { id: string; branch: string | null; head: string | null; changed: number | null; tasks: Task[]; verification: Verification | null; issues: string[] };
