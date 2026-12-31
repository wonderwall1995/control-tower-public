import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copyLocalSettings, DEV_DATABASE, devDefaults, devPorts } from '../../scripts/worktree.ts';
import { SettingsStore } from './settings.ts';

test('the main checkout keeps the shared database; each worktree gets its own stable name', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ct-worktree-'));
  try {
    const main = path.join(dir, 'main'), a = path.join(dir, 'control-tower-a'), b = path.join(dir, 'control-tower-b');
    await mkdir(path.join(main, '.git'), { recursive: true });
    for (const folder of [a, b]) { await mkdir(folder); await writeFile(path.join(folder, '.git'), 'gitdir: x'); }
    assert.deepEqual(devDefaults(main), { databaseUrl: DEV_DATABASE, worktree: false });
    const [one, two] = [devDefaults(a), devDefaults(b)];
    assert.deepEqual(devDefaults(a), one);
    for (const it of [one, two]) {
      assert.ok(it.worktree);
      assert.match(new URL(it.databaseUrl).pathname, /^\/ct_wt_[a-z0-9_]{1,57}$/);
    }
    assert.notEqual(one.databaseUrl, two.databaseUrl);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a worktree takes the lowest free port of whoever starts it first and keeps it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ct-ports-'));
  try {
    const main = path.join(dir, 'main');
    await mkdir(path.join(main, '.git'), { recursive: true });
    const tree = async (name: string) => {
      const root = path.join(dir, name), meta = path.join(main, '.git/worktrees', name);
      await mkdir(meta, { recursive: true });
      await mkdir(root);
      await writeFile(path.join(meta, 'gitdir'), `${path.join(root, '.git')}\n`);
      await writeFile(path.join(root, '.git'), `gitdir: ${meta}\n`);
      return root;
    };
    assert.deepEqual(devPorts(main, {}), { apiPort: 4310, uiPort: 5173 });
    const a = await tree('a'), b = await tree('b'), c = await tree('c'), d = await tree('d');
    assert.deepEqual(devPorts(a, { CLAUDECODE: '1' }), { apiPort: 4273, uiPort: 5273 });
    assert.equal(devPorts(b, { CLAUDECODE: '1' }).uiPort, 5274);
    assert.equal(devPorts(c, { CODEX_THREAD_ID: 't', CLAUDECODE: '1' }).uiPort, 5373);
    assert.equal(devPorts(d, {}).uiPort, 5473);
    assert.equal(devPorts(a, { CODEX_THREAD_ID: 't' }).uiPort, 5273); // handed over: the number stays
    await writeFile(path.join(a, '.local/dev-port.json'), JSON.stringify({ uiPort: '5273' }));
    assert.equal(devPorts(a, { CLAUDECODE: '1' }).uiPort, 5273);
    await writeFile(path.join(a, '.local/dev-port.json'), JSON.stringify({ uiPort: 99999 }));
    assert.equal(devPorts(a, { CLAUDECODE: '1' }).uiPort, 5273);
    await rm(a, { recursive: true });
    assert.equal(devPorts(await tree('e'), { CLAUDECODE: '1' }).uiPort, 5273); // a removed worktree frees its number
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a worktree copies the missing local settings from the main checkout once, without the database or Worker settings', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ct-copy-'));
  try {
    const main = path.join(dir, 'main'), tree = path.join(dir, 'tree');
    await mkdir(path.join(main, '.git/worktrees/tree'), { recursive: true });
    await mkdir(path.join(main, 'data/tc/.sync'), { recursive: true });
    await mkdir(path.join(tree, 'data/tc'), { recursive: true });
    await writeFile(path.join(tree, '.git'), `gitdir: ${path.join(main, '.git/worktrees/tree')}\n`);
    await writeFile(path.join(main, 'data/tc/tc-to-json.config.json'), '{}');
    await writeFile(path.join(main, 'data/tc/.sync/base.json'), '1');
    const source = new SettingsStore(path.join(main, '.local/settings')), target = new SettingsStore(path.join(tree, '.local/settings'));
    await source.write('github', { accounts: [] }, { a: 'token' });
    await source.write('common', {}, { databaseUrl: 'postgres://main' });
    await source.write('api', {}, { workerToken: 'w' });
    assert.deepEqual(await copyLocalSettings(main), []);
    assert.deepEqual(await copyLocalSettings(tree), ['github', 'TC 설정']);
    assert.equal((await target.read('github')).secrets.a, 'token');
    assert.deepEqual([(await target.read('common')).secrets, (await target.read('api')).secrets], [{}, {}]);
    await assert.rejects(readFile(path.join(tree, 'data/tc/.sync/base.json')), { code: 'ENOENT' });
    await target.write('github', { accounts: [] }, {}); // removed in the worktree: not brought back
    assert.deepEqual(await copyLocalSettings(tree), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
