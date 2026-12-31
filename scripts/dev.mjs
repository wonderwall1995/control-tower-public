import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { copyLocalSettings, devDefaults, devPorts, ensureDatabase } from './worktree.ts';
process.env.CONTROL_TOWER_DEV = '1';
// REQ-0023: the dev database from docker-compose.yml. Without it the API falls back to file logs.
// REQ-0059: a linked worktree uses its own ports and database; a variable that is already set wins.
const root = fileURLToPath(new URL('../', import.meta.url));
const own = devDefaults(root);
// REQ-0065: Grafana (and the database it depends on) starts with the dev server. The containers are shared by all
// checkouts, so a worktree must not recreate them with mounts into its own folder.
const compose = spawnSync('docker', ['compose', 'up', '-d', ...(own.worktree ? ['--no-recreate'] : []), 'grafana'], { cwd: root, stdio: 'inherit' });
if (compose.status !== 0) console.error('Grafana·DB 컨테이너를 켜지 못했습니다. Docker 실행 여부를 확인하세요(개발 서버는 계속 시작합니다).');
if (!process.env.CONTROL_TOWER_PORT || !process.env.CONTROL_TOWER_UI_PORT) {
  const ports = devPorts(root);
  process.env.CONTROL_TOWER_PORT ??= String(ports.apiPort);
  process.env.CONTROL_TOWER_UI_PORT ??= String(ports.uiPort);
}
const copied = await copyLocalSettings(root).catch(error => { console.error('본 폴더의 로컬 설정을 복사하지 못했습니다:', error.message); return []; });
if (copied.length) console.log(`본 폴더에서 복사한 로컬 설정: ${copied.join(', ')}`);
if (own.worktree && !process.env.CONTROL_TOWER_DATABASE_URL) {
  await ensureDatabase(own.databaseUrl).catch(error => console.error('worktree DB를 준비하지 못했습니다(파일 로그로 실행):', error.message || error.code));
}
process.env.CONTROL_TOWER_DATABASE_URL ??= own.databaseUrl;
let api;
try { api = await import('../packages/server/index.ts'); }
catch (error) {
  console.error('API 서버를 시작하지 못했습니다:', error instanceof Error ? error.message : error);
  process.exit(1);
}

let ui;
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  await Promise.allSettled([
    ui?.close(),
    api.close(),
  ]);
  process.exitCode = code;
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
try {
  ui = await createServer();
  if (stopping) await ui.close();
  else {
    await ui.listen();
    ui.printUrls();
    console.log('UI와 API가 함께 실행 중입니다. 종료: Ctrl+C');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  await stop(1);
}
