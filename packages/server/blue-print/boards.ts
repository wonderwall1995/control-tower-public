import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
type Json = Record<string, unknown>;
const object = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 20000): v is string => typeof v === 'string' && v.length <= max;
const list = (v: unknown, ok: (item: unknown) => boolean) => Array.isArray(v) && v.length <= 5000 && v.every(ok);

const behavior = (v: unknown) => object(v) && text(v.id, 100) && text(v.text, 2000) && text(v.spec, 2000) &&
  list(v.tcs, (id) => text(id, 200));
const part = (v: unknown) => object(v) && text(v.id, 100) && text(v.path, 500) && text(v.label, 200) && text(v.note) &&
  text(v.code, 2_000_000) && text(v.area, 10) && Number.isSafeInteger(v.start) && Number.isSafeInteger(v.end) &&
  (v.start as number) >= 1 && (v.end as number) >= (v.start as number) &&
  list(v.scopes, (s) => text(s, 100)) && list(v.behaviors, behavior) && object(v.added);
const layered = (v: unknown) => object(v) && text(v.target, 500) && list(v.parts, part);

export function validBoard(v: unknown, repo: string) {
  return object(v) && v.version === 1 && v.repo === repo && text(v.base, 64) && text(v.target, 500) &&
    list(v.parts, part) && list(v.library, part) && list(v.saved, layered) &&
    object(v.draft) && text(v.draft.commit, 64) && list(v.draft.parts, part) &&
    list(v.axes, (axis) => object(axis) && text(axis.name, 100) &&
      list(axis.layers, (layer) => object(layer) && text(layer.name, 100) && list(layer.ids, (id) => text(id, 100))));
}

/**
 * Blue-Print's results (pieces and file notes), one file per repository under data/blue-print. They cannot be
 * made again, so they are kept in Git with the product, not in .local (REQ-0095). The pieces carry code copies.
 */
export class BoardStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly root: string;
  constructor(root: string) {
    this.root = root;
  }
  private file(repo: string, suffix: string) {
    // Repository names are already limited to [A-Za-z0-9_.-]; the separator keeps owner and name apart.
    return path.join(this.root, repo.toLowerCase().replace('/', '__') + suffix);
  }
  private async raw(file: string) {
    try {
      return await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return null;
    }
  }
  /** null: another screen saved first. */
  private write(file: string, content: string, revision: string | null) {
    const done = this.queue.then(async () => {
      const previous = await this.raw(file);
      if ((previous === null ? null : digest(previous)) !== revision) return null;
      await mkdir(this.root, { recursive: true });
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, content, { flag: 'wx' });
        await rename(temp, file);
      } finally {
        await rm(temp, { force: true }).catch(() => undefined);
      }
      return { revision: digest(content) };
    });
    this.queue = done.catch(() => undefined);
    return done;
  }
  async read(repo: string): Promise<{ board: unknown; revision: string | null }> {
    const raw = await this.raw(this.file(repo, '.json'));
    return raw === null ? { board: null, revision: null } : { board: JSON.parse(raw), revision: digest(raw) };
  }
  save(repo: string, board: unknown, revision: string | null) {
    return this.write(this.file(repo, '.json'), JSON.stringify(board, null, 1) + '\n', revision);
  }
  async readNotes(repo: string): Promise<{ text: string | null; revision: string | null }> {
    const raw = await this.raw(this.file(repo, '.notes.yaml'));
    return { text: raw, revision: raw === null ? null : digest(raw) };
  }
  saveNotes(repo: string, yaml: string, revision: string | null) {
    return this.write(this.file(repo, '.notes.yaml'), yaml, revision);
  }
}
