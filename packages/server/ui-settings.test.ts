import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildApp } from './app.ts';
import { FileLogStore } from './log-file-store.ts';
import { SettingsStore } from './settings.ts';
import { uiSettingsRoutes } from './ui-settings.ts';

test('the light/dark choice is saved to .local settings; other origins and unknown modes are refused (REQ-0026)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ct-ui-'));
  const settings = new SettingsStore(path.join(dir, 'settings'));
  const app = await buildApp({ hosts: ['ct.test'], devOrigins: [], dist: tmpdir(), logs: new FileLogStore(path.join(dir, 'logs')), logSources: () => [], logToken: () => undefined,
    runs: null, db: async () => ({ configured: false, connected: false, logStore: 'file', message: '' }), features: [], projects: async () => ({}),
    routes: [(scope, { sameOrigin }) => uiSettingsRoutes(scope, { settings, sameOrigin })] });
  const put = (theme: string, origin = 'http://ct.test') => app.inject({ method: 'PUT', url: '/api/settings/ui', headers: { host: 'ct.test', origin, 'content-type': 'application/json' }, payload: JSON.stringify({ theme }) });
  try {
    assert.equal((await app.inject({ url: '/api/settings/ui', headers: { host: 'ct.test' } })).json().theme, 'light'); // nothing saved yet
    assert.equal((await put('dark')).statusCode, 200);
    assert.equal((await app.inject({ url: '/api/settings/ui', headers: { host: 'ct.test' } })).json().theme, 'dark');
    assert.equal(((await new SettingsStore(path.join(dir, 'settings')).read('ui')).value as { theme: string }).theme, 'dark'); // on disk: a fresh store reads it
    assert.equal((await put('light', 'https://evil.test')).statusCode, 403);
    assert.equal((await put('sepia')).statusCode, 400);

    // Help pages a feature skips (REQ-0098): kept next to the mode, unknown features refused.
    const hide = (helpHidden: string[]) => app.inject({ method: 'PUT', url: '/api/settings/ui', headers: { host: 'ct.test', origin: 'http://ct.test', 'content-type': 'application/json' }, payload: JSON.stringify({ helpHidden }) });
    assert.deepEqual((await hide(['rd', 'sc'])).json().helpHidden, ['rd', 'sc']);
    assert.equal((await app.inject({ url: '/api/settings/ui', headers: { host: 'ct.test' } })).json().theme, 'dark');
    assert.equal((await hide(['nope'])).statusCode, 400);
    // REQ-0095: code text size and line spacing are kept beside them, within their ranges.
    const code = (body: object) => app.inject({ method: 'PUT', url: '/api/settings/ui', headers: { host: 'ct.test', origin: 'http://ct.test', 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    assert.equal((await code({ codeSize: 18, codeGap: 40 })).statusCode, 200);
    const saved = (await app.inject({ url: '/api/settings/ui', headers: { host: 'ct.test' } })).json();
    assert.deepEqual([saved.theme, saved.codeSize, saved.codeGap], ['dark', 18, 40]);
    assert.equal((await code({ codeSize: 40 })).statusCode, 400);
    assert.equal((await code({ codeGap: 50 })).statusCode, 400);
    assert.equal((await code({ codeFont: 'D2Coding' })).json().codeFont, 'D2Coding');
    assert.equal((await code({ codeFont: 'x"; color: red' })).statusCode, 400);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});
