import { logKinds, logLevels, type LogEntry, type LogInput, type LogPage, type LogQuery } from '@control-tower/shared/logs.ts';

const contextKeys = new Set(['taskId', 'deliveryId', 'event', 'action', 'repository', 'ref', 'prNumber', 'status', 'previousStatus', 'durationMs']);
const key = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;
export class LogInputError extends Error {}
// Best effort only. Producers must never submit credentials or raw webhook bodies.
function clean(value: string) {
  return value.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g, '[REDACTED]')
    .replace(/((?:token|secret|password|authorization|api[_-]?key)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');
}
export function validateLog(value: unknown): LogInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LogInputError('로그 객체가 필요합니다.');
  const v = value as Record<string, unknown>;
  for (const name of ['project', 'source', 'event']) if (typeof v[name] !== 'string' || !key.test(v[name])) throw new LogInputError(`${name} 형식이 올바르지 않습니다.`);
  if (!logKinds.includes(v.kind as never) || !logLevels.includes(v.level as never)) throw new LogInputError('kind/level 형식이 올바르지 않습니다.');
  if (typeof v.message !== 'string' || !v.message.trim() || v.message.length > 4000) throw new LogInputError('message는 1~4000자여야 합니다.');
  if (typeof v.externalId !== 'string' || !v.externalId || v.externalId.length > 256) throw new LogInputError('externalId가 필요합니다(최대 256자).');
  if (typeof v.occurredAt !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(v.occurredAt) || !Number.isFinite(Date.parse(v.occurredAt))) throw new LogInputError('occurredAt은 ISO 날짜여야 합니다.');
  const context: NonNullable<LogInput['context']> = {};
  if (v.context !== undefined) {
    if (!v.context || typeof v.context !== 'object' || Array.isArray(v.context)) throw new LogInputError('context 형식이 올바르지 않습니다.');
    for (const [name, val] of Object.entries(v.context)) {
      if (!contextKeys.has(name) || !['string', 'number', 'boolean'].includes(typeof val) || (typeof val === 'number' && !Number.isFinite(val)) || (typeof val === 'string' && val.length > 500)) throw new LogInputError('context는 문서에 정의된 요약 필드만 허용합니다.');
      context[name] = typeof val === 'string' ? clean(val) : val as number | boolean;
    }
  }
  return { project: v.project as string, source: v.source as string, event: v.event as string, kind: v.kind as LogInput['kind'], level: v.level as LogInput['level'],
    message: clean(v.message), occurredAt: new Date(v.occurredAt).toISOString(), externalId: clean(v.externalId), context };
}
/** What a log search looks in, the same for every store (REQ-0023 review): message, event and the context values. */
export function searchText(entry: Pick<LogEntry, 'message' | 'event' | 'context'>): string {
  // Context values in key order (byte order, like PostgreSQL's COLLATE "C"), so a phrase across two values matches in both stores.
  const context = entry.context ?? {};
  return `${entry.message} ${entry.event} ${Object.keys(context).sort().map(key => context[key]).join(' ')}`.toLowerCase();
}
// The log contract (validation, store interface). Stores: FileLogStore (log-file-store.ts), PgLogStore (db/logs.ts).
export interface LogStore {
  append(input: LogInput): Promise<{ inserted: boolean; entry: LogEntry }>;
  query(query?: LogQuery): Promise<LogPage>;
}
export function validateQuery(params: URLSearchParams): LogQuery {
  const query: LogQuery = {};
  for (const name of ['project', 'source'] as const) {
    const value = params.get(name);
    if (value !== null) { if (!key.test(value)) throw new LogInputError(`${name} 형식 오류`); query[name] = value; }
  }
  for (const [name, choices] of [['kind', logKinds], ['level', logLevels]] as const) {
    const value = params.get(name);
    if (value !== null) { if (!(choices as readonly string[]).includes(value)) throw new LogInputError(`${name} 형식 오류`); Object.assign(query, { [name]: value }); }
  }
  const search = params.get('search');
  if (search !== null) { if (search.length > 200) throw new LogInputError('검색어는 최대 200자입니다.'); query.search = search; }
  const before = params.get('before');
  if (before !== null) { if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z\|[a-f0-9]{64}$/.test(before)) throw new LogInputError('잘못된 페이지 커서'); query.before = before; }
  if (params.has('limit')) {
    const limit = Number(params.get('limit'));
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new LogInputError('limit은 1~100입니다.');
    query.limit = limit;
  }
  return query;
}
