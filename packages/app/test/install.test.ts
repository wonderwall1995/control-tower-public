import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { install } from '../install.ts';

test('업데이트는 코드만 바꾸고 사용자 data·.local은 그대로 둔다', t => {
  const base = mkdtempSync(path.join(tmpdir(), 'ct-install-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const payload = path.join(base, 'payload'), home = path.join(base, 'home');
  const put = (root: string, file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const read = (file: string) => readFileSync(path.join(home, file), 'utf8');
  for (const [file, text] of Object.entries({ 'packages/shared/a.ts': 'v1', 'packages/shared/old.ts': 'v1', 'packages/rd/b.ts': 'v1', 'dist/index.html': 'v1',
    'node_modules/x/i.js': 'v1', 'package.json': '{}', 'data/tc.json': 'seed', 'data/gone.json': 'seed', 'build-id': '1' })) put(payload, file, text);

  install(payload, home);
  assert.equal(read('node_modules/@control-tower/shared/a.ts'), 'v1');
  assert.equal(read('data/tc.json'), 'seed');

  put(home, 'data/tc.json', 'mine');
  rmSync(path.join(home, 'data/gone.json'));
  put(home, '.local/settings/s.json', 'mine');
  put(payload, 'packages/shared/a.ts', 'v2');
  rmSync(path.join(payload, 'packages/shared/old.ts'));
  put(payload, 'build-id', '2');
  install(payload, home);
  assert.equal(read('node_modules/@control-tower/shared/a.ts'), 'v2');
  assert.equal(existsSync(path.join(home, 'packages/shared/old.ts')), false);
  assert.equal(read('data/tc.json'), 'mine');
  assert.equal(existsSync(path.join(home, 'data/gone.json')), false);
  assert.equal(read('.local/settings/s.json'), 'mine');
});
