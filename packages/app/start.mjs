// Started by the desktop app (src-tauri/src/main.rs) with its own node.exe: node start.mjs <user folder>
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { install } from './install.ts';

const home = path.resolve(process.argv[2]);
install(import.meta.dirname, home);
process.chdir(home);
// Fixed, because the page keeps its state per address. Not 4310: a development checkout may run on the same PC.
process.env.CONTROL_TOWER_PORT ??= '4390';
const { close } = await import(pathToFileURL(path.join(home, 'packages/server/index.ts')).href);
// The app holds the other end of stdin: when it exits, even by a crash, the server stops.
process.stdin.on('close', () => {
  setTimeout(() => process.exit(1), 5000).unref();
  void close().finally(() => process.exit());
}).resume();
console.log(`READY http://127.0.0.1:${process.env.CONTROL_TOWER_PORT}`);
