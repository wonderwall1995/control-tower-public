// Run/event records shared by server and web (REQ-0023, DEC-0017). Every feature records what it did as a run with events.
// `id` is common.feature.id: fixed, so feature tables can check their rows belong to them. Never renumber; append new features.
export const features = [
  { id: 1, key: 'ct', name: 'Control Tower', schema: null },
  { id: 2, key: 'tc', name: 'TC', schema: 'tc' },
  { id: 3, key: 'key-tagger', name: 'Key-tagger', schema: 'kt' },
  { id: 4, key: 'rd', name: 'Rusty-design', schema: 'rd' },
  { id: 5, key: 'api-factory', name: 'API Factory', schema: 'api_factory' },
  { id: 6, key: 'safe-room', name: 'Safe-room', schema: 'safe_room' },
  { id: 7, key: 'git-tracker', name: 'Git-tracker', schema: 'git_tracker' },
] as const;
export type FeatureKey = typeof features[number]['key'];
export const featureKeys = features.map(f => f.key) as FeatureKey[];
export const runStatuses = ['running', 'succeeded', 'failed', 'canceled'] as const;
export type RunStatus = typeof runStatuses[number];
export const eventLevels = ['info', 'warning', 'error'] as const;
export type EventLevel = typeof eventLevels[number];

export type Run = {
  id: string; feature: FeatureKey; kind: string; title: string; status: RunStatus;
  startedAt: string; finishedAt: string | null; summary: Record<string, unknown>;
  /** Feature-schema detail row (`<schema>.run`): what the run worked on. */
  target: string | null; detail: Record<string, unknown>;
};
export type RunEvent = { id: number; runId: string; level: EventLevel; message: string; occurredAt: string; data: Record<string, unknown> };
export type RunStart = { kind: string; title: string; target?: string; detail?: Record<string, unknown> };
export type RunFinish = { status: Exclude<RunStatus, 'running'>; summary?: Record<string, unknown> };
export type EventInput = { level: EventLevel; message: string; data?: Record<string, unknown> };
export type RunPage = { runs: Run[]; nextCursor: string | null };
export type DbStatus = { configured: boolean; connected: boolean; logStore: 'postgres' | 'file'; message: string };
