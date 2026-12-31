// Control-tower DB through SSH (REQ-0065). The local port stays open and the SSH connection is made again when it has dropped.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { Client as SshClient } from 'ssh2';

export type DbSsh = { host: string; port: string; username: string; pemPath: string };
export type DbRoute = { url: string; ssl?: tls.ConnectionOptions; close: () => void };

export const dbSsh = (values: Record<string, unknown>): DbSsh => ({ host: String(values.sshHost ?? ''), port: String(values.sshPort ?? ''), username: String(values.sshUser ?? ''), pemPath: String(values.sshKey ?? '') });

/** The address to connect to: the given one, or a local port forwarded to it when an SSH host is set. */
export async function throughSsh(url: string, ssh: DbSsh): Promise<DbRoute> {
  if (!ssh.host) return { url, close: () => {} };
  const trusted = process.env.CONTROL_TOWER_DB_SSH_FINGERPRINT?.trim();
  if (!trusted || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(trusted)) throw new Error('SSH 호스트 지문을 확인하세요.');
  if (ssh.port && (!/^\d{1,5}$/.test(ssh.port) || Number(ssh.port) < 1 || Number(ssh.port) > 65535)) throw new Error('SSH 포트를 확인하세요.');
  const target = new URL(url);
  const dbHost = target.hostname.replace(/^\[|\]$/g, ''), dbPort = Number(target.port || 5432);
  if (!path.isAbsolute(ssh.pemPath) || !statSync(ssh.pemPath).isFile() || statSync(ssh.pemPath).size > 64 * 1024) throw new Error('SSH 키 경로는 이 PC에 있는 PEM 파일의 절대 경로여야 합니다.');
  const privateKey = readFileSync(ssh.pemPath);
  let open: Promise<SshClient> | null = null;
  // Trust is supplied by the server operator, independently of editable connection settings.
  const connect = () => open ??= new Promise<SshClient>((ok, fail) => {
    const client = new SshClient();
    client.on('ready', () => ok(client)).on('error', error => { open = null; fail(error); }).on('close', () => { open = null; });
    client.connect({
      hostVerifier: (key: Buffer) => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '') === trusted,
      host: ssh.host, port: Number(ssh.port) || 22, username: ssh.username, privateKey, keepaliveInterval: 30_000, keepaliveCountMax: 3, readyTimeout: 10_000 });
  }).catch(error => { open = null; throw error; });
  await connect();
  const server = net.createServer(socket => {
    socket.on('error', () => {});
    connect().then(client => client.forwardOut('127.0.0.1', socket.remotePort ?? 0, dbHost, dbPort, (error, stream) => {
      if (error) { socket.destroy(); return; }
      stream.on('error', () => socket.destroy());
      socket.pipe(stream).pipe(socket);
    })).catch(() => socket.destroy());
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => ok()); });
  const sslmode = target.searchParams.get('sslmode');
  target.searchParams.delete('sslmode');
  target.hostname = '127.0.0.1';
  target.port = String((server.address() as net.AddressInfo).port);
  return {
    url: target.href,
    // The certificate is still checked against the database's own name, not the local end of the tunnel.
    ...(sslmode && sslmode !== 'disable' ? { ssl: { ...(net.isIP(dbHost) ? {} : { servername: dbHost }), checkServerIdentity: (_: string, cert: tls.PeerCertificate) => tls.checkServerIdentity(dbHost, cert) } } : {}),
    close: () => { server.close(); void open?.then(client => client.end()).catch(() => {}); },
  };
}
