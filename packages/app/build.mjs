// REQ-0099: builds the installer that runs without this repository or Node. It publishes nothing.
import { execFileSync, execSync } from 'node:child_process';
import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const app = import.meta.dirname, root = path.resolve(app, '../..');
const payload = path.join(app, 'payload'), deploy = path.join(app, 'payload-deploy');
const run = (command, cwd = root) => execSync(command, { cwd, stdio: 'inherit' });

run('pnpm build');
for (const folder of [payload, deploy]) rmSync(folder, { recursive: true, force: true });
mkdirSync(payload);

// Tracked files only, so ignored local settings, keys and real DB exports never enter the installer.
const tracked = execFileSync('git', ['ls-files', '-z', 'packages/server', 'packages/shared', 'packages/rd', 'data'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
for (const file of tracked) {
  if (!/\.test\.[cm]?[jt]s$/.test(file) && !file.startsWith('packages/rd/test/')) cpSync(path.join(root, file), path.join(payload, file));
}
cpSync(path.join(root, 'dist'), path.join(payload, 'dist'), { recursive: true });

run(`pnpm --filter @control-tower/server deploy --prod --legacy --config.node-linker=hoisted "${deploy}"`);
renameSync(path.join(deploy, 'node_modules'), path.join(payload, 'node_modules'));
rmSync(deploy, { recursive: true, force: true });
// Copies of the workspace packages; install.ts links the real ones.
for (const name of ['@control-tower', '@wonderwall1995']) rmSync(path.join(payload, 'node_modules', name), { recursive: true, force: true });

// The TC settings file is Git-ignored (it names a Google Sheet). The app starts with a local file that needs no key.
const columns = ['ID', '대분류', '중분류', '소분류', '사전 조건', '동작', '기대 결과', '테스트데이터', '결과', '비고', '맥락', '환경'];
const json = (file, value) => writeFileSync(path.join(payload, file), JSON.stringify(value, null, 2) + '\n');
json('data/tc/tc-to-json.config.json', { provider: { type: 'file', path: 'local-sheet.json' }, headerRow: 1, idColumn: 'ID', columns,
  axes: ['대분류', '중분류', '소분류', '환경'], contextColumn: '맥락', fragmentSheet: '조각', dataDir: '.', sources: [{ key: 'Web', sheet: 'Web' }, { key: 'App', sheet: 'App' }] });
json('data/tc/local-sheet.json', { sheets: { Web: [columns], App: [columns] } });

json('package.json', { private: true, type: 'module' });
writeFileSync(path.join(payload, 'build-id'), new Date().toISOString());
for (const file of ['start.mjs', 'install.ts']) cpSync(path.join(app, file), path.join(payload, file));
cpSync(process.execPath, path.join(payload, 'node.exe'));

run('pnpm exec tauri build --config src-tauri/tauri.release.conf.json', app);
