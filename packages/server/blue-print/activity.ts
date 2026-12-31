import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

type Entry = { name: string; time: number };

export class ActivityStore {
  private queue = Promise.resolve();

  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private file(repo: string) {
    const id = createHash('sha256').update(repo.toLowerCase()).digest('hex');
    return path.join(this.root, id + '.json');
  }

  async read(repo: string): Promise<Entry[]> {
    try {
      return JSON.parse(await readFile(this.file(repo), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  record(repo: string, name: string, coalesce = false) {
    const time = Date.now();
    const write = this.queue.then(async () => {
      const entries = await this.read(repo);
      if (coalesce && entries[0]?.name === name && time - entries[0].time < 60000) entries.shift();
      entries.unshift({ name, time });
      await mkdir(this.root, { recursive: true });
      const target = this.file(repo);
      const temp = target + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(entries.slice(0, 100)), { flag: 'wx', mode: 0o600 });
        await rename(temp, target);
      } catch (error) {
        await unlink(temp).catch(() => undefined);
        throw error;
      }
    });
    this.queue = write.catch(() => undefined);
    return write;
  }
}
