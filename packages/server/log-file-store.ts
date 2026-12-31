import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { LogEntry, LogInput, LogPage, LogQuery } from '@control-tower/shared/logs.ts';
import { searchText, validateLog, type LogStore } from './logs.ts';

// File log store: used when no database is configured (DEC-0017); PostgreSQL is db/logs.ts.
function cursor(entry: LogEntry) { return `${entry.receivedAt}|${entry.id}`; }
// One process owns this directory. Atomic rename publishes only complete, synced records.
// No automatic retention: a provider acknowledgement never deletes this archive.
export class FileLogStore implements LogStore {
  private queue: Promise<unknown> = Promise.resolve();
  private lastReceived = 0;
  private readonly directory: string;
  constructor(directory: string) { this.directory = directory; }
  append(raw: LogInput): Promise<{ inserted: boolean; entry: LogEntry }> {
    const operation = this.queue.then(async () => {
      const input = validateLog(raw);
      const id = createHash('sha256').update(JSON.stringify([input.project, input.source, input.externalId])).digest('hex');
      await mkdir(this.directory, { recursive: true });
      const file = path.join(this.directory, `${id}.json`);
      try { return { inserted: false, entry: JSON.parse(await readFile(file, 'utf8')) as LogEntry }; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      this.lastReceived = Math.max(Date.now(), this.lastReceived + 1);
      const entry: LogEntry = { ...input, schemaVersion: 1, id, receivedAt: new Date(this.lastReceived).toISOString() };
      // A fixed temp filename is safe because writes are serialized by the owning process.
      const temporary = `${file}.tmp`;
      const handle = await open(temporary, 'w', 0o600);
      try { await handle.writeFile(JSON.stringify(entry), 'utf8'); await handle.sync(); } finally { await handle.close(); }
      const { rename } = await import('node:fs/promises');
      await rename(temporary, file);
      return { inserted: true, entry };
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async query(query: LogQuery = {}): Promise<LogPage> {
    await this.queue;
    let names: string[];
    try { names = await readdir(this.directory); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; names = []; }
    const all: LogEntry[] = [];
    // Serial reads bound file descriptors; malformed persisted data is an error, never an empty success.
    for (const name of names.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
      const record = JSON.parse(await readFile(path.join(this.directory, name), 'utf8')) as LogEntry;
      validateLog(record);
      if (record.schemaVersion !== 1 || `${record.id}.json` !== name || !Number.isFinite(Date.parse(record.receivedAt))) throw new Error('Invalid log archive');
      all.push(record);
      this.lastReceived = Math.max(this.lastReceived, Date.parse(record.receivedAt));
    }
    const matches = all.filter(e => (!query.project || e.project === query.project) && (!query.source || e.source === query.source) && (!query.kind || e.kind === query.kind) && (!query.level || e.level === query.level)
      && (!query.search || searchText(e).includes(query.search.toLowerCase())));
    matches.sort((a, b) => cursor(a) < cursor(b) ? 1 : cursor(a) > cursor(b) ? -1 : 0);
    const page = matches.filter(e => !query.before || cursor(e) < query.before).slice(0, (query.limit ?? 50) + 1);
    const hasMore = page.length > (query.limit ?? 50);
    if (hasMore) page.pop();
    return { entries: page, nextCursor: hasMore ? cursor(page.at(-1)!) : null, total: matches.length,
      projects: [...new Set(all.map(e => e.project))].sort(), sources: [...new Set(all.map(e => e.source))].sort(), hooks: all.filter(e => e.kind === 'hook').length };
  }
}
