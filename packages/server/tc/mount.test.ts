import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mountTc } from './mount.ts';

async function serve(configPath: string, origins: string[] = []) {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const handle = mountTc({ configPath, origins });
  server.on('request', (req, res) => { void handle(req, res, new URL(req.url ?? '/', 'http://localhost')).then(done => { if (!done) res.writeHead(404).end(); }); });
  return { origin: `http://127.0.0.1:${port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

test('tc API is mounted under /api/tc with its token and Origin guards intact', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ct-tc-'));
  const missing = await serve(path.join(dir, 'none.json'));
  try {
    assert.deepEqual(await (await fetch(`${missing.origin}/api/tc/session`)).json(), { configured: false });
  } finally { await missing.close(); }
  const config = path.join(dir, 'tc-to-json.config.json');
  await writeFile(config, JSON.stringify({ provider: { type: 'file', path: 'sheet.json' }, sheet: 'TC', headerRow: 1, idColumn: 'ID', axes: [], dataDir: 'data' }));
  await mkdir(path.join(dir, 'data/tcs'), { recursive: true });
  await writeFile(path.join(dir, 'data/tcs/a-1.json'), JSON.stringify({ schemaVersion: 1, id: 'a-1', fields: { ID: 'a-1' } }));
  const app = await serve(config, ['http://127.0.0.1:5173']);
  try {
    const session = await (await fetch(`${app.origin}/api/tc/session`)).json() as { token: string; api: string };
    assert.equal(session.api, '/api/tc');
    assert.equal((await fetch(`${app.origin}/api/tc/state`)).status, 403);
    const headers = { 'x-tc2j-token': session.token };
    const tcs = await (await fetch(`${app.origin}/api/tc/sources/0/tcs`, { headers })).json() as { tcs: { id: string }[] };
    assert.deepEqual(tcs.tcs.map(tc => tc.id), ['a-1']);
    assert.equal((await fetch(`${app.origin}/api/tc/state`, { headers: { ...headers, origin: 'http://evil.test' } })).status, 403);
    assert.equal((await fetch(`${app.origin}/api/tc/state`, { headers: { ...headers, origin: 'http://127.0.0.1:5173' } })).status, 200);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});
