import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';

// Run against the locally started production server: node --test packages/server/http.smoke.ts (not in `pnpm test`: it needs the server)
const port = Number(process.env.CONTROL_TOWER_PORT || 4310);
test('production HTTP serves the UI and blocks writes, unknown APIs, remote hosts and traversal', async () => {
  async function status(url: string, method = 'GET', host = `127.0.0.1:${port}`) {
    return await new Promise<number | undefined>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path: url, method, headers: { Host: host }, timeout: 25000 }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout'))); req.end();
    });
  }
  assert.equal(await status('/'), 200);
  assert.equal(await status('/api/projects'), 200);
  assert.equal(await status('/api/projects', 'POST'), 405);
  assert.equal(await status('/api/unknown'), 404);
  assert.equal(await status('/api/projects', 'GET', 'evil.example'), 403);
  assert.equal(await status('/%2e%2e%5cpackage.json'), 403);
});
