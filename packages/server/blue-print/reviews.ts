import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';

export type SourceRef = { repository: string; commit: string; path: string };
export type Review = { definition: string; body: string; related: string };
export type RecordSet = { source: SourceRef; bp?: Review; safeRoom?: Review };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export class ReviewStore {
  private queue: Promise<void> = Promise.resolve();
  private readonly root: string;
  constructor(root: string) {
    this.root = root;
  }
  private file(source: SourceRef) {
    return path.join(this.root, digest(JSON.stringify([source.repository, source.commit, source.path])) + '.json');
  }
  async read(source: SourceRef) {
    let raw: string;
    try {
      raw = await readFile(this.file(source), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { record: { source } as RecordSet, revision: null };
    }
    const record = JSON.parse(raw) as RecordSet;
    if (this.file(record.source) !== this.file(source)) throw Error('검토 기록의 출처가 다릅니다.');
    return { record, revision: digest(raw) };
  }
  async linked(source: SourceRef) {
    const linked: { path: string; review: Review; author: 'bp' | 'safeRoom' }[] = [];
    const names = await readdir(this.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const name of names) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const record = JSON.parse(await readFile(path.join(this.root, name), 'utf8')) as RecordSet;
      if (record.source.repository !== source.repository || record.source.commit !== source.commit) continue;
      for (const author of ['bp', 'safeRoom'] as const) {
        const review = record[author];
        if (review?.related === source.path) linked.push({ path: record.source.path, author, review });
      }
    }
    return linked;
  }
  save(source: SourceRef, author: 'bp' | 'safeRoom', review: Review, revision: string | null) {
    const write = this.queue.then(async () => {
      const previous = await this.read(source);
      if (previous.revision !== revision) return null;
      const record = { ...previous.record, [author]: review };
      const raw = JSON.stringify(record, null, 2) + '\n';
      await mkdir(this.root, { recursive: true });
      const target = this.file(source);
      const temp = target + '.' + randomUUID() + '.tmp';
      await writeFile(temp, raw, { flag: 'wx', mode: 0o600 });
      try {
        await rename(temp, target);
      } catch (error) {
        await unlink(temp).catch(() => undefined);
        throw error;
      }
      return { record, revision: digest(raw) };
    });
    this.queue = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }
}
