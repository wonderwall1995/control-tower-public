import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildApp } from './app.ts';
import { FileLogStore } from './log-file-store.ts';
import { readSecretsSync, SettingsStore } from './settings.ts';
import { readSection, resolve, saveSection, settingsSectionRoutes, keepPassword } from './settings-sections.ts';
import { uiSettingsRoutes } from './ui-settings.ts';
import { factoryTargets, importFactoryTargets } from './api-factory/settings.ts';
import { FactoryQueue } from './api-factory/queue.ts';
import { keyTaggerStored } from './key-tagger/settings.ts';
import { mountKeyTagger } from './key-tagger/mount.ts';
import { withKeyFile } from './tc/providers.ts';
import type { Config } from './tc/config.ts';

const temp = () => mkdtemp(path.join(tmpdir(), 'ct-settings-'));

async function appWith(dir: string, extra: Parameters<typeof settingsSectionRoutes>[1]['actions'] = {}) {
  const settings = new SettingsStore(path.join(dir, 'settings'));
  const app = await buildApp({ hosts: ['ct.test'], devOrigins: [], dist: tmpdir(), logs: new FileLogStore(path.join(dir, 'logs')), logSources: () => [], logToken: () => undefined,
    runs: null, db: async () => ({ configured: false, connected: false, logStore: 'file', message: '' }), features: [], projects: async () => ({}),
    routes: [(scope, { sameOrigin }) => settingsSectionRoutes(scope, { settings, sameOrigin, actions: extra }), (scope, { sameOrigin }) => uiSettingsRoutes(scope, { settings, sameOrigin })] });
  const send = (method: 'PUT' | 'POST', url: string, body: unknown, origin = 'http://ct.test') =>
    app.inject({ method, url, headers: { host: 'ct.test', origin, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
  const get = (url: string) => app.inject({ url, headers: { host: 'ct.test' } });
  return { app, settings, send, get };
}

test('a section is validated, secrets are kept, cleared and never returned, and a saved value wins over the environment (REQ-0027)', async () => {
  const dir = await temp();
  const store = new SettingsStore(dir);
  const before = process.env.CONTROL_TOWER_WORKER_URL;
  try {
    process.env.CONTROL_TOWER_WORKER_URL = 'https://env.workers.dev';
    assert.deepEqual(resolve(await readSection(store, 'api'), 'api', 'workerUrl'), { value: 'https://env.workers.dev', source: '환경 변수 CONTROL_TOWER_WORKER_URL' });
    const saved = await saveSection(store, 'api', { values: { workerUrl: 'https://saved.workers.dev' }, secrets: { inboundToken: 'tok' } });
    assert.deepEqual(saved.secrets.inboundToken, { set: true, env: false });
    assert.ok(!JSON.stringify(saved).includes('tok'));
    assert.deepEqual(resolve(await readSection(store, 'api'), 'api', 'workerUrl'), { value: 'https://saved.workers.dev', source: 'Settings 저장값' });
    await saveSection(store, 'api', { values: { workerUrl: '' } }); // secret left out: kept
    assert.equal((await readSection(store, 'api')).secrets.inboundToken, 'tok');
    await saveSection(store, 'api', { values: { workerUrl: '' }, secrets: { inboundToken: '' } }); // empty: removed
    assert.equal((await readSection(store, 'api')).secrets.inboundToken, undefined);

    // REQ-0065: the page gets the database address back without its password, and a save without one keeps it for the same server only.
    const put = (databaseUrl: string) => saveSection(store, 'common', { values: {}, secrets: { databaseUrl } });
    await put('postgres://u:p%40ss@db:5433/ct?sslmode=verify-full');
    await assert.rejects(put('postgres://u@db:5433/other'), /다시 입력/);
    const shownDb = await put('postgres://u@db:5433/other?sslmode=verify-full');
    assert.deepEqual(shownDb.connection, { host: 'db', port: '5433', database: 'other', user: 'u', ssl: true, hasPassword: true });
    assert.ok(!JSON.stringify(shownDb).includes('p%40ss'));
    assert.equal((await readSection(store, 'common')).secrets.databaseUrl, 'postgres://u:p%40ss@db:5433/other?sslmode=verify-full');
    assert.equal(keepPassword('postgres://u@elsewhere:5433/other', 'postgres://u:p@db:5433/other'), 'postgres://u@elsewhere:5433/other');
    assert.equal((await put('')).connection, null);

    // Checked at save time like the running code would (review): a Worker address the collector refuses is not stored.
    await assert.rejects(saveSection(store, 'api', { values: { workerUrl: 'http://worker.example.com/path' } }), /workers\.dev/);

    const row = { repository: 'org/app', repo: '../app', target: 'app', profile: '', observed: 'map.json' };
    await assert.rejects(saveSection(store, 'api-factory', { values: { targets: Array.from({ length: 13 }, (_, i) => ({ ...row, repository: `org/a${i}` })) } }), /최대 12개/);
    await assert.rejects(saveSection(store, 'api-factory', { values: { targets: [{ ...row, repository: 'no-slash' }] } }), /형식/);
    await assert.rejects(saveSection(store, 'api-factory', { values: { targets: [{ ...row, target: '' }] } }), /필수/);
    await assert.rejects(saveSection(store, 'api-factory', { values: { targets: [{ ...row, observed: [] }, { ...row, observed: [] }] } }), /두 번/); // one repository, two rows
    const af = await saveSection(store, 'api-factory', { values: { dir: '', targets: [{ ...row, observed: ['map.json', '', 'map.json'] }] } });
    assert.deepEqual((af.values.targets as { observed: string[] }[])[0]!.observed, ['map.json']);
    assert.deepEqual(factoryTargets((await store.read('api-factory')).value), { 'org/app': { repo: '../app', target: 'app', observed: ['map.json'] } });
    // Never saved vs saved empty: the first falls back to targets.json, the second means no targets.
    assert.equal(factoryTargets(undefined), undefined);
    assert.deepEqual(factoryTargets({ dir: '', targets: [] }), {});
  } finally {
    if (before === undefined) delete process.env.CONTROL_TOWER_WORKER_URL; else process.env.CONTROL_TOWER_WORKER_URL = before;
    await rm(dir, { recursive: true, force: true });
  }
});

test('concurrent saves: a removed token stays removed, a stale page gets 409, display fields both stay (REQ-0027 review 2)', async () => {
  const dir = await temp();
  const { app, settings, send, get } = await appWith(dir);
  try {
    for (let round = 0; round < 20; round++) {
      await saveSection(settings, 'api', { values: { workerUrl: '' }, secrets: { inboundToken: 'tok' } });
      // One request removes the token, the other changes only the address; requests start in alternating order.
      const remove = () => send('PUT', '/api/settings/section/api', { values: { workerUrl: '' }, secrets: { inboundToken: '' } });
      const address = () => send('PUT', '/api/settings/section/api', { values: { workerUrl: 'https://w.workers.dev' } });
      await Promise.all(round % 2 ? [remove(), address()] : [address(), remove()]);
      assert.equal((await new SettingsStore(path.join(dir, 'settings')).read('api')).secrets.inboundToken, undefined, `round ${round}`); // on disk
    }
    // Two pages that read the same version: the first save wins, the second is refused instead of overwriting.
    const { version } = (await get('/api/settings/section/api')).json() as { version: string };
    const [a, b] = await Promise.all([
      send('PUT', '/api/settings/section/api', { values: { workerUrl: 'https://a.workers.dev' }, version }),
      send('PUT', '/api/settings/section/api', { values: { workerUrl: 'https://b.workers.dev' }, version }),
    ]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409]);
    // Theme and width sent at once by two requests: both kept.
    await Promise.all([send('PUT', '/api/settings/ui', { theme: 'dark' }), send('PUT', '/api/settings/ui', { rightWidth: 350 })]);
    assert.deepEqual((await get('/api/settings/ui')).json(), { theme: 'dark', rightWidth: 350, helpHidden: [] });
    assert.equal((await send('PUT', '/api/settings/section/safe-room', { values: { view: 'all' } }, 'https://evil.test')).statusCode, 403);
    assert.equal((await send('PUT', '/api/settings/section/safe-room', { values: { view: 'sideways' } })).statusCode, 400);
    assert.equal((await send('PUT', '/api/settings/section/key-tagger', { values: {} })).statusCode, 400); // KT saves through its own windows
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

test('a save is all or nothing across both files, and the older two-file layout is still read (REQ-0027 review 3)', async () => {
  const dir = await temp();
  try {
    // The layout before generations: read as is, replaced by the first save.
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ api: { workerUrl: 'https://old.workers.dev' } }));
    await writeFile(path.join(dir, 'secrets.json'), JSON.stringify({ api: { inboundToken: 'old' } }));
    const store = new SettingsStore(dir);
    assert.deepEqual(await store.read('api'), { value: { workerUrl: 'https://old.workers.dev' }, secrets: { inboundToken: 'old' } });
    assert.equal(readSecretsSync(dir).api?.inboundToken, 'old');
    await saveSection(store, 'api', { values: { workerUrl: 'https://a.workers.dev' }, secrets: { inboundToken: 't1' } });
    assert.ok(!existsSync(path.join(dir, 'secrets.json'))); // no stale copy left beside the generation
    // The switch fails after both new files were written: both stay the old ones.
    await mkdir(path.join(dir, 'current.json.tmp'));
    await assert.rejects(saveSection(store, 'api', { values: { workerUrl: 'https://b.workers.dev' }, secrets: { inboundToken: 't2' } }));
    const after = await new SettingsStore(dir).read('api');
    assert.deepEqual([(after.value as { workerUrl: string }).workerUrl, after.secrets.inboundToken], ['https://a.workers.dev', 't1']);
    await rm(path.join(dir, 'current.json.tmp'), { recursive: true });
    await saveSection(store, 'api', { values: { workerUrl: 'https://b.workers.dev' }, secrets: { inboundToken: 't2' } }); // the queue keeps working
    assert.equal(readSecretsSync(dir).api?.inboundToken, 't2');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('KT: a failed save answers with an error and changes nothing; old files are imported once (REQ-0027 review 4)', async t => {
  const dir = await temp();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new SettingsStore(path.join(dir, 'settings'));
  const old = path.join(dir, 'old');
  await mkdir(old);
  await writeFile(path.join(old, 'db-slots.json'), JSON.stringify({ db1: { name: 'a', password: 'pw' } }));
  const stored = await keyTaggerStored(store, old);
  assert.deepEqual([stored.slots, stored.hermes], [{ db1: { name: 'a', password: 'pw' } }, undefined]);
  assert.ok(readSecretsSync(path.join(dir, 'settings'))['key-tagger']!.slots!.includes('pw')); // a secret, not a plain setting
  await writeFile(path.join(old, 'db-slots.json'), '{}'); // the old file is not read again
  assert.deepEqual((await keyTaggerStored(store, old)).slots, { db1: { name: 'a', password: 'pw' } });

  let fail = false;
  const route = mountKeyTagger({ workspace: path.join(dir, 'ws'), localDir: path.join(dir, 'local'), origins: [],
    stored: { ...stored, save: async (key, value) => { if (fail) throw new Error('디스크 쓰기 실패'); await stored.save(key, value); } } });
  const server = createServer(async (req, res) => { if (!(await route(req, res, new URL(req.url ?? '/', 'http://x')))) res.writeHead(404).end(); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); route.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/key-tagger`;
  const { token } = await (await fetch(`${base}/session`)).json() as { token: string };
  const call = async (channel: string, args: unknown[] = []) => (await fetch(`${base}/call/${channel}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-key-tagger-token': token }, body: JSON.stringify({ args }) })).json() as Promise<{ ok: boolean; value?: any; error?: string }>;
  const profile = (name: string) => ({ activeId: 'p1', logoutOnExit: false, profiles: [{ id: 'p1', name, serverUrl: 'http://127.0.0.1:1', apiKey: 'k', ssh: {}, vaultPath: '' }] });

  assert.equal((await call('hermes:saveConfig', [profile('first')])).ok, true);
  assert.equal((await call('db:addSlot')).value, 'db2');
  fail = true;
  const refused = await call('hermes:saveConfig', [profile('second')]);
  assert.equal(refused.ok, false);
  assert.match(refused.error ?? '', /디스크 쓰기 실패/);
  assert.equal((await call('hermes:loadConfig')).value.profiles[0].name, 'first'); // memory unchanged
  assert.equal((await call('db:saveSlot', ['db2', { name: 'b', folderName: '', host: 'h', port: '5432', database: 'd', user: 'u', password: 'p', ssh: {}, ssl: false }])).ok, false);
  assert.equal((await call('db:loadSlot', ['db2'])).value.host, '');
  fail = false;
  assert.equal((await call('hermes:saveConfig', [profile('third')])).ok, true);
  const disk = await keyTaggerStored(new SettingsStore(path.join(dir, 'settings')), old); // what a restart reads
  assert.equal((disk.hermes as { profiles: { name: string }[] }).profiles[0]!.name, 'third');
  assert.equal((disk.slots as Record<string, { host: string }>).db2!.host, ''); // the refused connection did not ride along
});

test('API Factory: targets import checks everything first and never merges; paths are relative to control-tower (REQ-0027 review 1)', async () => {
  const dir = await temp();
  const store = new SettingsStore(path.join(dir, 'settings'));
  const work = path.join(dir, 'ct', '.local', 'api-factory');
  try {
    await mkdir(work, { recursive: true });
    assert.match(await importFactoryTargets(store, work, true), /없어/); // no file: nothing to do
    await writeFile(path.join(work, 'targets.json'), '{broken');
    await assert.rejects(importFactoryTargets(store, work, true), /JSON/);
    await writeFile(path.join(work, 'targets.json'), JSON.stringify(Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`org/a${i}`, { repo: 'r', target: `t${i}` }]))));
    await assert.rejects(importFactoryTargets(store, work, true), /13개/);
    assert.equal((await store.read('api-factory')).value, undefined); // nothing stored by a refused import
    await writeFile(path.join(work, 'targets.json'), JSON.stringify({ 'org/app': { repo: 'r', target: 't', observed: ['m.json'] }, 'org/api': { repo: 'r2', target: 't2' } }));
    assert.match(await importFactoryTargets(store, work, true), /2개/);
    assert.deepEqual(Object.keys(factoryTargets((await store.read('api-factory')).value)!), ['org/app', 'org/api']);
    await readFile(path.join(work, 'targets.json')); // left in place
    // Saved with an empty list later: the Settings button can import again; with targets it refuses rather than merge.
    await saveSection(store, 'api-factory', { values: { dir: '', targets: [] } });
    assert.match(await importFactoryTargets(store, work, true), /이미/); // start-up import only when never saved
    assert.match(await importFactoryTargets(store, work, false), /2개/);
    await assert.rejects(importFactoryTargets(store, work, false), /이미 있어/);

    // Relative paths: control-tower first; the old parent-folder base only when the file is there alone; both present is an error.
    const ct = path.join(dir, 'ct');
    const queue = new FactoryQueue(work, ct, new FileLogStore(path.join(dir, 'logs')), { legacyRoot: dir });
    await mkdir(path.join(ct, 'here'));
    await mkdir(path.join(dir, 'before'));
    assert.equal(queue.where('here'), path.join(ct, 'here'));
    assert.equal(queue.where('before'), path.join(dir, 'before'));
    assert.equal(queue.where('missing'), path.join(ct, 'missing'));
    await mkdir(path.join(dir, 'here'));
    assert.throws(() => queue.where('here'), /절대 경로/);
    assert.equal(queue.where(path.join(dir, 'here')), path.join(dir, 'here'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the Settings import button runs the feature action and reports refusals as 400 (REQ-0027 review)', async () => {
  const dir = await temp();
  const work = path.join(dir, 'work');
  await mkdir(work);
  const settings0 = new SettingsStore(path.join(dir, 'settings'));
  const { app, send, get } = await appWith(dir, { 'api-factory': { 'import-targets': { label: '가져오기', run: () => importFactoryTargets(settings0, work, false) } } });
  try {
    assert.deepEqual((await get('/api/settings/section/api-factory')).json().actions, [{ name: 'import-targets', label: '가져오기' }]);
    await writeFile(path.join(work, 'targets.json'), '[]');
    assert.equal((await send('POST', '/api/settings/section/api-factory/action/import-targets', {})).statusCode, 400);
    await writeFile(path.join(work, 'targets.json'), JSON.stringify({ 'org/app': { repo: 'r', target: 't' } }));
    const done = await send('POST', '/api/settings/section/api-factory/action/import-targets', {});
    assert.equal(done.statusCode, 200);
    assert.equal(done.json().values.targets.length, 1);
    assert.equal((await send('POST', '/api/settings/section/api-factory/action/nothing', {})).statusCode, 404);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

test('TC key: Settings first, then the config file, then its environment variable; server and CLI share this (REQ-0027 review)', () => {
  const sheets = () => ({ provider: { type: 'sheets', spreadsheetId: 's', credentialsEnv: 'TC2J_GOOGLE_KEY' } }) as unknown as Config;
  const a = sheets();
  assert.equal(withKeyFile(a, '/keys/settings.json'), 'Settings › TC');
  assert.equal((a.provider as { keyFile?: string }).keyFile, '/keys/settings.json');
  const b = sheets();
  (b.provider as { keyFile?: string }).keyFile = '/keys/config.json';
  assert.equal(withKeyFile(b, undefined), 'TC 설정 파일 provider.keyFile');
  assert.equal(withKeyFile(sheets(), undefined), '환경 변수 TC2J_GOOGLE_KEY');
  assert.equal(withKeyFile({ provider: { type: 'file', path: 'x' } } as unknown as Config, '/k'), '파일 저장소(키 불필요)');
});

test('Common DB binds password reuse to the stored route and reports safe errors (REQ-0077)', async t => {
  const dir = await temp();
  const { app, settings, send } = await appWith(dir);
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const saved = 'postgres://u:fixture@db/ct';
  await saveSection(settings, 'common', { values: {}, secrets: { databaseUrl: saved } });
  const ssh = { host: 'mock.invalid', port: '22', username: 'sample', pemPath: 'missing-key-fixture' };
  const values = { sshHost: ssh.host, sshPort: ssh.port, sshUser: ssh.username, sshKey: ssh.pemPath };
  await assert.rejects(saveSection(settings, 'common', { values: { ...values, sshPort: '65536' } }), /포트/);
  const check = (body: object) => send('POST', '/api/settings/db-test', body);
  for (const payload of [{ ssh }, { url: 'postgres://u@db/ct', ssh }]) {
    const result = await check(payload);
    assert.equal(result.statusCode, 400);
    assert.match(result.json().error, /다시 입력/);
  }
  for (const databaseUrl of [undefined, 'postgres://u@db/ct']) {
    await assert.rejects(saveSection(settings, 'common', { values, secrets: databaseUrl ? { databaseUrl } : {} }), /다시 입력/);
  }
  for (const databaseUrl of ['https://db/ct', 'postgres://db', 'postgres://u@db/ct?host=other', 'postgres://u@db/ct?sslmode=disable&sslmode=require']) {
    await assert.rejects(saveSection(settings, 'common', { values: {}, secrets: { databaseUrl } }), /DB 주소/);
    assert.equal((await check({ url: databaseUrl })).statusCode, 400);
  }
  assert.equal((await readSection(settings, 'common')).secrets.databaseUrl, saved);
  const failure = await check({ ssh, url: saved });
  assert.equal(failure.statusCode, 400);
  assert.equal(failure.json().error, 'DB 연결에 실패했습니다. 접속 정보와 SSH 설정을 확인하세요.');
  await saveSection(settings, 'common', { values, secrets: { databaseUrl: saved } });
  for (const change of [{ host: '' }, { port: '2222' }, { username: 'other' }, { pemPath: 'new' }]) {
    assert.match((await check({ ssh: { ...ssh, ...change } })).json().error, /다시 입력/);
  }
  await assert.rejects(saveSection(settings, 'common', { values: {} }), /다시 입력/);
});

test('Compose password survives URL encoding and stays behind explicit URLs (REQ-0077)', t => {
  const common = { values: {}, secrets: {} };
  const env = process.env;
  const before = { ...env };
  t.after(() => {
    for (const key of ['CONTROL_TOWER_DATABASE_URL', 'CONTROL_TOWER_COMPOSE_DB_PASSWORD']) {
      if (before[key] === undefined) delete env[key];
      else env[key] = before[key];
    }
  });
  delete env.CONTROL_TOWER_DATABASE_URL;
  env.CONTROL_TOWER_COMPOSE_DB_PASSWORD = 'fixture%40@:/#?=';
  const result = resolve(common, 'common', 'databaseUrl');
  const url = new URL(String(result.value));
  assert.equal(url.host, 'db:5432');
  assert.equal(decodeURIComponent(url.password), env.CONTROL_TOWER_COMPOSE_DB_PASSWORD);
  env.CONTROL_TOWER_DATABASE_URL = 'postgres://explicit/ct';
  assert.equal(resolve(common, 'common', 'databaseUrl').value, env.CONTROL_TOWER_DATABASE_URL);
});
