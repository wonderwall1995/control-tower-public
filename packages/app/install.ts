import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const CODE = ['packages', 'dist', 'node_modules', 'package.json'];
/** Workspace packages are linked, not copied: Node does not run TypeScript that really lies under node_modules. */
const LINKS = { '@control-tower/shared': 'shared', '@wonderwall1995/control-tower-rd': 'rd' };

/**
 * Unpacks the installed program into the user's folder, because the server keeps data/ and .local/ beside its code.
 * A new build replaces the code only. data/ is filled once and .local/ is never touched.
 */
export function install(payload: string, home: string) {
  mkdirSync(home, { recursive: true });
  const build = readFileSync(path.join(payload, 'build-id'), 'utf8'), stamp = path.join(home, 'build-id');
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== build) {
    rmSync(stamp, { force: true });
    for (const name of CODE) {
      rmSync(path.join(home, name), { recursive: true, force: true, maxRetries: 5 });
      cpSync(path.join(payload, name), path.join(home, name), { recursive: true });
    }
    for (const [name, folder] of Object.entries(LINKS)) {
      const link = path.join(home, 'node_modules', name);
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(path.join(home, 'packages', folder), link, 'junction');
    }
    // Written last: an interrupted copy starts over.
    writeFileSync(stamp, build);
  }
  const data = path.join(home, 'data');
  if (!existsSync(data)) {
    rmSync(data + '.new', { recursive: true, force: true });
    cpSync(path.join(payload, 'data'), data + '.new', { recursive: true });
    renameSync(data + '.new', data);
  }
}
