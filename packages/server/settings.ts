// control-tower central settings (REQ-0024, REQ-0027): one place for every feature's settings, in .local (Git-ignored), never the database.
//   <dir>/current.json                        { generation }                 which generation is live
//   <dir>/generations/<id>/settings.json      { <section>: plain settings }  returned to the page
//   <dir>/generations/<id>/secrets.json       { <section>: { <name>: secret } }  mode 0600, never returned to the page
// A save writes a whole new generation and then replaces current.json, so the two files always change together: after a failure
// or a crash both are the old ones or both the new ones. Before the first save the older layout (<dir>/settings.json, secrets.json) is read.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** control-tower/.local/settings: the one place the server, its CLIs and the tests read settings from. */
export const SETTINGS_DIR = fileURLToPath(new URL('../../.local/settings/', import.meta.url));

type Sections = Record<string, unknown>;
type Secrets = Record<string, Record<string, string>>;
export type SectionData = { value: unknown; secrets: Record<string, string> };

const parse = (text: string) => JSON.parse(text) as unknown;
const notFound = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** Where the live files are: the current generation, or the older layout before the first save. */
function liveDir(dir: string, current: string | null): string {
  if (current === null) return dir;
  const generation = (parse(current) as { generation?: unknown }).generation;
  if (typeof generation !== 'string' || !/^[0-9a-z-]{8,64}$/.test(generation)) throw new Error('설정 current.json 형식 오류');
  return path.join(dir, 'generations', generation);
}

/** Secrets read without the store (pnpm test reads the test database address before any server runs). */
export function readSecretsSync(dir: string): Secrets {
  let current: string | null = null;
  try { current = readFileSync(path.join(dir, 'current.json'), 'utf8'); } catch (error) { if (!notFound(error)) throw error; }
  try { return parse(readFileSync(path.join(liveDir(dir, current), 'secrets.json'), 'utf8')) as Secrets; }
  catch (error) { if (notFound(error)) return {}; throw error; }
}

export class SettingsStore {
  private readonly dir: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(dir: string) { this.dir = dir; }

  private async readAll(): Promise<{ sections: Sections; secrets: Secrets }> {
    let current: string | null = null;
    try { current = await readFile(path.join(this.dir, 'current.json'), 'utf8'); } catch (error) { if (!notFound(error)) throw error; }
    const live = liveDir(this.dir, current);
    const json = async <T>(name: string): Promise<T> => {
      try { return parse(await readFile(path.join(live, name), 'utf8')) as T; } catch (error) { if (notFound(error)) return {} as T; throw error; }
    };
    return { sections: await json<Sections>('settings.json'), secrets: await json<Secrets>('secrets.json') };
  }

  private static async writeFile(file: string, value: unknown) {
    const handle = await open(file, 'w', 0o600);
    try { await handle.writeFile(JSON.stringify(value, null, 2), 'utf8'); await handle.sync(); } finally { await handle.close(); }
  }

  private async writeAll(sections: Sections, secrets: Secrets) {
    const generation = `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;
    const live = path.join(this.dir, 'generations', generation);
    await mkdir(live, { recursive: true });
    await SettingsStore.writeFile(path.join(live, 'secrets.json'), secrets);
    await SettingsStore.writeFile(path.join(live, 'settings.json'), sections);
    const pointer = path.join(this.dir, 'current.json');
    await SettingsStore.writeFile(`${pointer}.tmp`, { generation });
    await rename(`${pointer}.tmp`, pointer); // the switch: one file replaced atomically
    // Clean-up after the switch; a failure here leaves only unused files behind.
    try {
      for (const old of await readdir(path.join(this.dir, 'generations'))) if (old !== generation) await rm(path.join(this.dir, 'generations', old), { recursive: true, force: true });
      await rm(path.join(this.dir, 'settings.json'), { force: true });
      await rm(path.join(this.dir, 'secrets.json'), { force: true });
    } catch (error) { console.error('지난 설정 세대를 지우지 못했습니다', error); }
  }

  /** A section's plain settings (or undefined) and its secrets, after every save already asked for. */
  async read(section: string): Promise<SectionData> {
    await this.queue;
    const { sections, secrets } = await this.readAll();
    return { value: sections[section], secrets: secrets[section] ?? {} };
  }

  /**
   * Read, change and write one section as one step: saves run one after another, and each one starts from what the
   * previous one stored, so two saves never undo each other. `change` may throw to refuse (nothing is written).
   */
  update<T = SectionData>(section: string, change: (current: SectionData) => SectionData | Promise<SectionData>, result?: (saved: SectionData) => T): Promise<T> {
    const operation = this.queue.then(async () => {
      const { sections, secrets } = await this.readAll();
      const next = await change({ value: sections[section], secrets: secrets[section] ?? {} });
      sections[section] = next.value;
      secrets[section] = next.secrets;
      await this.writeAll(sections, secrets);
      return result ? result(next) : next as T;
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  /** Replaces a section. */
  async write(section: string, value: unknown, secrets: Record<string, string>): Promise<void> {
    await this.update(section, () => ({ value, secrets }));
  }
}
