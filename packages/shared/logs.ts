export const logKinds = ['hook', 'task', 'system'] as const;
export const logLevels = ['info', 'warning', 'error'] as const;
export type LogKind = typeof logKinds[number];
export type LogLevel = typeof logLevels[number];
export type LogInput = {
  project: string; source: string; kind: LogKind; level: LogLevel;
  event: string; message: string; occurredAt: string; externalId: string;
  context?: Record<string, string | number | boolean>;
};
export type LogEntry = LogInput & { schemaVersion: 1; id: string; receivedAt: string };
export type LogQuery = { project?: string; source?: string; kind?: LogKind; level?: LogLevel; search?: string; before?: string; limit?: number };
export type LogPage = { entries: LogEntry[]; nextCursor: string | null; total: number; projects: string[]; sources: string[]; hooks: number };
export type LogSourceStatus = { id: string; state: 'unconfigured' | 'waiting' | 'received' | 'error'; checkedAt: string | null; message: string };
