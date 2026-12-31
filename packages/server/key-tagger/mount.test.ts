import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mountKeyTagger, safeCsvName } from './mount.ts';
import { reportedRun, type RunOutcome } from '../run-outcome.ts';
import { ACTION_CHANNELS } from './runs.ts';
import { CHANNELS } from '@control-tower/shared/key-tagger/channels.ts';

// Channels the page calls that stay Electron-only (docs/key-tagger.md, App review) or are done in the browser.
const NOT_MOUNTED = new Set(['dialog:openCsv', 'local:importFile', 'ssh:pickPemFile',
  'workspace:pick', 'workspace:save', 'workspace:open', 'local:openDownloads', 'ced:pickDir', 'ced:setDir', 'ced:reveal']);

async function start(t: { after(fn: () => void): void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-mount-'));
  const route = mountKeyTagger({ workspace: path.join(root, 'ws'), localDir: path.join(root, 'local'), origins: [] });
  const outcomes: (RunOutcome | undefined)[] = [];
  const server = createServer(async (req, res) => {
    if (!(await route(req, res, new URL(req.url ?? '/', 'http://x')))) res.writeHead(404).end();
    outcomes.push(reportedRun(res));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); route.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/key-tagger`;
  const { token } = await (await fetch(`${base}/session`)).json() as { token: string };
  const call = (channel: string, args: unknown[] = [], headers: Record<string, string> = { 'x-key-tagger-token': token }) =>
    fetch(`${base}/call/${channel}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ args }) });
  return { root, base, token, call, outcomes };
}

test('every page channel is mounted unless listed as Electron-only', async t => {
  const { call } = await start(t);
  const missing: string[] = [];
  for (const channel of Object.values(CHANNELS)) {
    if (NOT_MOUNTED.has(channel)) continue;
    // A known channel never answers 404; it may still fail its own argument checks.
    if ((await call(channel)).status === 404) missing.push(channel);
  }
  assert.deepEqual(missing, []);
  for (const channel of NOT_MOUNTED) assert.equal((await call(channel)).status, 404, channel);
  // Legacy (REQ-0030): the page can no longer reach these; the product list beside Lorebook still works.
  for (const channel of ['lorebook:list', 'lorebook:read', 'lorebook:write', 'lorebook:delete', 'lorebook:newPath', 'lorebook:getColumnComments',
    'backup:list', 'backup:save', 'backup:restore', 'backup:delete', 'local:clearTmp']) assert.equal((await call(channel)).status, 404, channel);
});

test('calls need the token and a same-origin page', async t => {
  const { call, token } = await start(t);
  assert.equal((await call('workspace:get', [], {})).status, 403);
  assert.equal((await call('workspace:get', [], { 'x-key-tagger-token': token.replace(/.$/, c => c === '0' ? '1' : '0') })).status, 403);
  assert.equal((await call('workspace:get', [], { 'x-key-tagger-token': token, origin: 'http://evil.test' })).status, 403);
  assert.equal((await call('workspace:get')).status, 200);
});

test('secrets stay on the server and paths stay in the workspace', async t => {
  const { call, root } = await start(t);
  await call('hermes:saveConfig', [{ profiles: [{ id: 'a', name: 'A', serverUrl: 'http://127.0.0.1:1', apiKey: 'secret-key', ssh: {} }] }]);
  const loaded = await (await call('hermes:loadConfig')).json() as { value: { profiles: Array<Record<string, unknown>> } };
  assert.equal(loaded.value.profiles[0]!.hasKey, true);
  assert.equal(JSON.stringify(loaded).includes('secret-key'), false);
  assert.match(fs.readFileSync(path.join(root, 'local', 'hermes-config.json'), 'utf8'), /secret-key/);
  const outside = await (await call('local:readFile', [path.join(root, 'local', 'hermes-config.json')])).json() as { ok: boolean };
  assert.equal(outside.ok, false);
});

test('upload names are plain .csv names', () => {
  assert.equal(safeCsvName('a.csv'), 'a.csv');
  assert.equal(safeCsvName('../x.csv'), null);
  assert.equal(safeCsvName('a/b.csv'), 'a_b.csv');
  assert.equal(safeCsvName('x.txt'), null);
  assert.equal(safeCsvName('.csv'), null);
});

test('a channel failure is reported to the run recorder, thrown or returned as ok:false (REQ-0023)', async t => {
  const { call, outcomes } = await start(t);
  const tested = await (await call('db:testConnection', ['db1'])).json() as { ok: boolean; value: { ok: boolean } };
  assert.deepEqual([tested.ok, tested.value.ok], [true, false]); // the page sees a 200 with value.ok false
  assert.equal((outcomes.at(-1) as { status?: string } | undefined)?.status, 'failed');
  await call('local:listPresets');
  assert.equal(outcomes.at(-1), undefined); // a success reports nothing; the status code decides
});

test('every recorded Key-tagger channel is mounted on the Web server', () => {
  assert.deepEqual([...ACTION_CHANNELS].filter(channel => NOT_MOUNTED.has(channel)), []);
});
