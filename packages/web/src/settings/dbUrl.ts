/** The parts of a PostgreSQL connection as the Settings form takes them (REQ-0065). */
export type DbParts = { host: string; port: string; database: string; user: string; password: string; ssl: boolean };

export const EMPTY_DB: DbParts = { host: '', port: '5432', database: '', user: '', password: '', ssl: false };

/** '' until host, database and user are filled in, so a half-typed form never replaces the stored address. */
export function dbUrl(p: DbParts): string {
  const host = p.host.trim(), database = p.database.trim(), user = p.user.trim(), port = p.port.trim() || '5432';
  if (!host || !database || !user || !/^\d{1,5}$/.test(port)) return '';
  const auth = encodeURIComponent(user) + (p.password ? ':' + encodeURIComponent(p.password) : '');
  return `postgres://${auth}@${host.includes(':') ? `[${host}]` : host}:${port}/${encodeURIComponent(database)}${p.ssl ? '?sslmode=verify-full' : ''}`;
}
