import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { throughSsh } from './tunnel.ts';

const listen = (server: net.Server) => new Promise<number>(ok => server.listen(0, '127.0.0.1', () => ok((server.address() as net.AddressInfo).port)));

test('without an SSH host the address is used as it is', async () => {
  const route = await throughSsh('postgres://u@db/ct', { host: '', port: '', username: '', pemPath: '' });
  assert.equal(route.url, 'postgres://u@db/ct');
});

test('with an SSH host the database is reached through a local port, and TLS keeps the database name', async t => {
  const before = process.env.CONTROL_TOWER_DB_SSH_FINGERPRINT;
  t.after(() => {
    if (before === undefined) delete process.env.CONTROL_TOWER_DB_SSH_FINGERPRINT;
    else process.env.CONTROL_TOWER_DB_SSH_FINGERPRINT = before;
  });
  const key = ssh2.utils.generateKeyPairSync('ed25519');
  const pem = path.join(mkdtempSync(path.join(os.tmpdir(), 'ct-tunnel-')), 'key');
  writeFileSync(pem, key.private);
  const echo = net.createServer(socket => socket.pipe(socket));
  const echoPort = await listen(echo);
  const forwarded: string[] = [];
  const server = new ssh2.Server({ hostKeys: [key.private] }, client => {
    client.on('authentication', context => context.accept()).on('ready', () => client.on('tcpip', (accept, _reject, info) => {
      forwarded.push(`${info.destIP}:${info.destPort}`);
      const stream = accept(), upstream = net.connect(echoPort, '127.0.0.1');
      stream.pipe(upstream).pipe(stream);
    })).on('error', () => {});
  });
  const sshPort = await new Promise<number>(ok => server.listen(0, '127.0.0.1', function (this: net.Server) { ok((this.address() as net.AddressInfo).port); }));
  t.after(() => { server.close(); echo.close(); });
  const tunnel = { host: '127.0.0.1', port: String(sshPort), username: 'me', pemPath: pem };
  delete process.env.CONTROL_TOWER_DB_SSH_FINGERPRINT;
  await assert.rejects(throughSsh('postgres://u@db.internal/ct', tunnel), /지문/);
  process.env.CONTROL_TOWER_DB_SSH_FINGERPRINT = 'SHA256:' + 'A'.repeat(43);
  await assert.rejects(throughSsh('postgres://u@db.internal/ct', tunnel));
  assert.deepEqual(forwarded, []);
  const publicKey = Buffer.from(key.public.split(' ')[1], 'base64');
  process.env.CONTROL_TOWER_DB_SSH_FINGERPRINT = 'SHA256:' + createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, '');
  const route = await throughSsh('postgres://u:p@db.internal:5433/ct?sslmode=verify-full', { host: '127.0.0.1', port: String(sshPort), username: 'me', pemPath: pem });
  try {
    const url = new URL(route.url);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.search, '');
    assert.equal(route.ssl?.servername, 'db.internal');
    const reply = await new Promise<string>((ok, fail) => {
      const socket = net.connect(Number(url.port), '127.0.0.1', () => socket.write('ping'));
      socket.once('data', data => { ok(String(data)); socket.destroy(); }).once('error', fail);
    });
    assert.equal(reply, 'ping');
    assert.deepEqual(forwarded, ['db.internal:5433']);
  } finally { route.close(); }
});
