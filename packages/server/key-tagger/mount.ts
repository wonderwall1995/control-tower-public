import type { IncomingMessage, ServerResponse } from 'node:http';
import { reportRun } from '../run-outcome.ts';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Client as SshClient } from 'ssh2';
import type { SFTPWrapper, Stats, FileEntryWithStats } from 'ssh2';
import { isSafeAlias, makeExecOps, sshRunner, startAliasTunnel } from './sshAlias.ts';
import type { RemoteOps } from './sshAlias.ts';
import { createCedSender } from './cedTransfer.ts';
import { makeWorkspace, makeSessionState, localHandlers, csvHandlers, dbHandlers, normalizeSlots, keyinfoHandlers, generateCed, lorebookHandlers } from './index.ts';
import type { Ctx, Handlers, SlotId, SshConfig, DbSlotConfig, DbSlots } from './index.ts';

/**
 * Key-tagger (dbviewer-tagger desktop, REQ-0018) at /api/key-tagger/*. This is the Electron main process moved
 * behind HTTP: one user, one workspace (data/key-tagger), full features (SSH tunnels, Hermes, vault transfer).
 * The deployed web demo's sessions, sample resets and blocked features are deliberately not carried over.
 *   GET  /api/key-tagger/session        token for the same-origin page
 *   POST /api/key-tagger/call/<channel> { args } → { ok, value } | { ok: false, error }
 *   GET  /api/key-tagger/events?token=   progress notifications (SSE)
 *   POST /api/key-tagger/upload?name=    CSV upload into S3-downloads/local-downloads
 * Every route but /session needs the token, and the Origin (when sent) must be this server or a dev origin.
 * Electron-only parts (file/folder dialogs, opening Explorer, choosing another workspace) are not mounted:
 * docs/key-tagger.md lists them with their review.
 */
/** stored: DB slots and Hermes profiles from the central settings (REQ-0027, section "key-tagger" secrets) and a way to save them back. */
export type KeyTaggerStored = { slots: unknown; hermes: unknown; save: (key: 'slots' | 'hermes', value: unknown) => Promise<void> };
type Options = { workspace: string; localDir: string; origins: string[]; stored?: KeyTaggerStored };
type Route = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;

const MB = 1024 * 1024;
const MAX_JSON = 20 * MB;
// The desktop app had no upload limit (it copied local files); this keeps one bad upload from filling the disk.
const MAX_UPLOAD = 500 * MB;

export function mountKeyTagger({ workspace, localDir, origins, stored }: Options): Route & { close(): void } {
  const token = randomBytes(24).toString('hex');
  const WS = makeWorkspace(workspace);
  const state = makeSessionState();
  const streams = new Set<ServerResponse>();
  fs.mkdirSync(localDir, { recursive: true });
  const local = (name: string) => path.join(localDir, name);

  const ctx: Ctx = {
    ws: WS,
    state,
    emit: (channel, data) => {
      const line = `event: message\ndata: ${JSON.stringify({ channel, data })}\n\n`;
      for (const res of streams) res.write(line);
    },
    slots: { load: loadSlots, save: saveSlots },
    cedDir: () => path.join(WS.root, 'CED'),
    tunnel: { open: ensureTunnel, close: closeTunnel },
    // The page only ever holds paths inside the workspace; a browser request must not read other files on this PC.
    allowOutsidePaths: false,
  };

  // ── Secrets (replaces Electron safeStorage, DEC-0014): plain JSON in .local, never sent back to the page ──
  function readJson(file: string): any {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }
  function writeSecret(file: string, value: unknown): void {
    const tmp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  // With `stored` (REQ-0027) the slots and Hermes profiles live in the central settings: read once here, kept in memory,
  // and every change is written back through `stored.save`. Without it they stay in localDir as before (tests, CLI).
  const DB_SLOTS_PATH = local('db-slots.json');
  let slotsCopy: unknown = stored ? stored.slots : undefined;
  function loadSlots(): DbSlots {
    return normalizeSlots((stored ? slotsCopy : readJson(DB_SLOTS_PATH)) ?? {});
  }
  // The memory copy changes only after the central settings saved it, so a failed save is reported and not kept.
  async function saveSlots(slots: DbSlots): Promise<void> {
    if (!stored) return writeSecret(DB_SLOTS_PATH, slots);
    await stored.save('slots', slots);
    slotsCopy = slots;
  }

  // ── Hermes Agent API (read-only) ──
  const HERMES_CONFIG_PATH = local('hermes-config.json');
  const HERMES_MAX_PROFILES = 10;
  const HERMES_FIRST_PROFILE_ID = 'p-first';
  const hermesVerified = new Set<string>();
  interface HermesSsh { enabled: boolean; host: string; port: string; username: string; pemPath: string; alias: string }
  interface HermesProfile { id: string; name: string; serverUrl: string; apiKey: string; ssh: HermesSsh; vaultPath: string }
  interface HermesConfig { activeId: string; logoutOnExit: boolean; profiles: HermesProfile[] }

  const newHermesProfileId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const emptyHermesProfile = (name: string, id: string = newHermesProfileId()): HermesProfile =>
    ({ id, name, serverUrl: '', apiKey: '', ssh: { enabled: false, host: '', port: '22', username: '', pemPath: '', alias: '' }, vaultPath: '' });
  function normalizeHermesSsh(value: any): HermesSsh {
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    return { enabled: value?.enabled === true, host: text(value?.host), port: text(value?.port) || '22', username: text(value?.username), pemPath: text(value?.pemPath), alias: text(value?.alias) };
  }
  let hermesCopy: unknown = stored ? stored.hermes : undefined;
  async function writeHermes(value: unknown): Promise<void> {
    if (!stored) return writeSecret(HERMES_CONFIG_PATH, value);
    await stored.save('hermes', value);
    hermesCopy = value;
  }
  function loadHermesConfig(): HermesConfig {
    const raw = (stored ? hermesCopy : readJson(HERMES_CONFIG_PATH)) as any;
    let profiles: HermesProfile[] = [];
    if (raw && Array.isArray(raw.profiles)) {
      profiles = raw.profiles.slice(0, HERMES_MAX_PROFILES).map((p: any, i: number) => ({
        id: typeof p?.id === 'string' && p.id ? p.id : newHermesProfileId(),
        name: typeof p?.name === 'string' && p.name.trim() ? p.name.trim() : `프로필 ${i + 1}`,
        serverUrl: typeof p?.serverUrl === 'string' ? p.serverUrl : '',
        apiKey: typeof p?.apiKey === 'string' ? p.apiKey : '',
        ssh: normalizeHermesSsh(p?.ssh),
        vaultPath: typeof p?.vaultPath === 'string' ? p.vaultPath.trim() : '',
      }));
    }
    if (profiles.length === 0) profiles = [emptyHermesProfile('프로필 1', HERMES_FIRST_PROFILE_ID)];
    const activeId = profiles.some((p) => p.id === raw?.activeId) ? (raw.activeId as string) : profiles[0]!.id;
    return { activeId, logoutOnExit: raw?.logoutOnExit === true, profiles };
  }

  async function resolveHermesTarget(skipVerify: boolean): Promise<{ base: string; apiKey: string; profileId: string }> {
    const cfg = loadHermesConfig();
    const profile = cfg.profiles.find((p) => p.id === cfg.activeId) ?? cfg.profiles[0]!;
    if (!profile.serverUrl) throw new Error('Hermes 서버 주소를 먼저 설정하세요');
    if (!profile.apiKey) throw new Error('API 키가 없어요. 키를 입력하세요');
    if (cfg.logoutOnExit && !skipVerify && !hermesVerified.has(profile.id)) throw new Error('로그아웃 상태예요. 설정 화면에서 연결 확인을 눌러 주세요');
    let url: URL;
    try { url = new URL(profile.serverUrl); } catch { throw new Error('서버 주소 형식이 올바르지 않아요'); }
    if (profile.ssh.enabled && (profile.ssh.alias || profile.ssh.host)) {
      const remotePort = parseInt(url.port) || (url.protocol === 'https:' ? 443 : 80);
      const key = `hermes:${profile.id}`;
      const localPort = profile.ssh.alias
        ? await ensureAliasTunnel(key, profile.ssh.alias, url.hostname, remotePort)
        : await ensureTunnel(key, profile.ssh, url.hostname, remotePort);
      url.hostname = '127.0.0.1';
      url.port = String(localPort);
    }
    return { base: url.toString().replace(/\/$/, ''), apiKey: profile.apiKey, profileId: profile.id };
  }

  function describeHermesError(e: unknown): string {
    if (e instanceof Error) {
      const code = (e as { cause?: { code?: string } }).cause?.code;
      if (e.name === 'TimeoutError') return '서버가 응답하지 않아요 (시간 초과)';
      if (e.message === 'fetch failed') return `서버에 연결하지 못했어요${code ? ` (${code})` : ''}`;
      return e.message;
    }
    return String(e);
  }

  async function hermesGet(urlPath: string, skipVerify = false): Promise<unknown> {
    try {
      const { base, apiKey, profileId } = await resolveHermesTarget(skipVerify);
      const res = await fetch(`${base}${urlPath}`, { method: 'GET', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        const err: { error?: { message?: string } } = await res.json().catch(() => ({}));
        throw new Error(err?.error?.message ?? `HTTP ${res.status}`);
      }
      hermesVerified.add(profileId);
      return res.json();
    } catch (e) { throw new Error(describeHermesError(e)); }
  }

  // ── CED → Hermes server's Obsidian vault (SFTP or the system ssh alias) ──
  const VAULT_CED_DIR = 'CED';
  interface VaultSession { ops: RemoteOps; root: string; close: () => void }
  const vaultJoin = (...parts: string[]) => parts.join('/').replace(/\/+/g, '/');

  function activeHermesProfile(): HermesProfile {
    const cfg = loadHermesConfig();
    const profile = cfg.profiles.find((p) => p.id === cfg.activeId) ?? cfg.profiles[0]!;
    if (cfg.logoutOnExit && !hermesVerified.has(profile.id)) throw new Error('로그아웃 상태예요. Hermes 설정 화면에서 연결 확인을 눌러 주세요');
    return profile;
  }

  function openVaultSession(profile: HermesProfile): Promise<VaultSession> {
    const root = profile.vaultPath.replace(/\/+$/, '');
    if (!root || !root.startsWith('/')) return Promise.reject(new Error('볼트 경로를 절대 경로로 입력해 주세요 (예: /home/사용자/문서/Obsidian Vault)'));
    if (!profile.ssh.enabled) return Promise.reject(new Error('Hermes 설정에서 SSH 터널 사용을 먼저 켜 주세요'));
    if (profile.ssh.alias) {
      if (!isSafeAlias(profile.ssh.alias)) return Promise.reject(new Error('SSH 별칭에 쓸 수 없는 글자가 있어요'));
      return Promise.resolve({ ops: makeExecOps(sshRunner(profile.ssh.alias)), root, close: () => {} });
    }
    if (!profile.ssh.host || !profile.ssh.username || !profile.ssh.pemPath) return Promise.reject(new Error('Hermes 설정의 SSH 항목(별칭, 또는 호스트, 사용자, 키)을 먼저 채워 주세요'));
    return new Promise((resolve, reject) => {
      const ssh = new SshClient();
      let settled = false;
      const fail = (e: Error) => { if (!settled) { settled = true; try { ssh.end(); } catch { /* already closed */ } reject(e); } };
      ssh.on('ready', () => {
        ssh.sftp((err, sftp) => {
          if (err) return fail(err);
          settled = true;
          resolve({ ops: sftpAsRemoteOps(sftp), root, close: () => { try { ssh.end(); } catch { /* already closed */ } } });
        });
      });
      ssh.on('error', fail);
      try {
        ssh.connect({ host: profile.ssh.host, port: parseInt(profile.ssh.port) || 22, username: profile.ssh.username, privateKey: readPem(profile.ssh.pemPath), readyTimeout: 15_000 });
      } catch (e) { fail(e instanceof Error ? e : new Error(String(e))); }
    });
  }

  function sftpAsRemoteOps(sftp: SFTPWrapper): RemoteOps {
    return {
      stat: (p) => new Promise((res, rej) => sftp.stat(p, (e, s: Stats) => (e ? rej(e) : res({ isDirectory: s.isDirectory(), size: s.size })))),
      readdir: (p) => new Promise((res, rej) => sftp.readdir(p, (e, l: FileEntryWithStats[]) => (e ? rej(e) : res(l.map((f) => ({ filename: f.filename, isDirectory: f.attrs.isDirectory() })))))),
      mkdir: (p) => new Promise((res, rej) => sftp.mkdir(p, (e) => (e ? rej(e) : res()))),
      readFile: (p) => new Promise((res, rej) => sftp.readFile(p, (e, b) => (e ? rej(e) : res(b)))),
      writeFile: (p, data) => new Promise((res, rej) => sftp.writeFile(p, data, (e) => (e ? rej(e) : res()))),
      unlink: (p) => new Promise((res, rej) => sftp.unlink(p, (e) => (e ? rej(e) : res()))),
      // Plain SFTP rename fails when the target exists: try OpenSSH's overwrite extension, else delete then rename.
      rename: (from, to) => new Promise((res, rej) => {
        sftp.ext_openssh_rename(from, to, (e) => {
          if (!e) return res();
          sftp.unlink(to, () => sftp.rename(from, to, (e2) => (e2 ? rej(e2) : res())));
        });
      }),
    };
  }

  const isNotFound = (e: unknown) => (e as { code?: number })?.code === 2;
  async function ensureRemoteDirs(ops: RemoteOps, root: string, segments: string[]): Promise<string> {
    let cur = root;
    for (const seg of segments) {
      cur = vaultJoin(cur, seg);
      try { await ops.stat(cur); } catch (e) { if (!isNotFound(e)) throw e; await ops.mkdir(cur); }
    }
    return cur;
  }

  function describeVaultError(e: unknown): string {
    const err = e as { message?: string; code?: number | string; level?: string };
    if (err?.level === 'client-authentication') return 'SSH 인증에 실패했어요. 사용자 이름과 키를 확인해 주세요';
    if (err?.code === 'ECONNREFUSED') return 'SSH 서버에 연결하지 못했어요 (연결 거부). 서버가 켜져 있는지 확인해 주세요';
    if (err?.code === 'ENOTFOUND' || err?.code === 'EHOSTUNREACH') return 'SSH 호스트를 찾을 수 없어요';
    if (err?.code === 3) return '볼트에 쓸 권한이 없어요';
    if (err?.code === 2) return '볼트 경로를 찾을 수 없어요';
    return e instanceof Error ? e.message : String(e);
  }

  // The PEM path is typed in the page (no file dialog on the web): it must be an absolute path to a file.
  function readPem(pemPath: string): Buffer {
    if (!path.isAbsolute(pemPath)) throw new Error('PEM 키 경로는 이 PC의 절대 경로여야 해요');
    const stat = fs.statSync(pemPath);
    if (!stat.isFile() || stat.size > 64 * 1024) throw new Error('PEM 키 파일이 아니에요');
    return fs.readFileSync(pemPath);
  }

  // ── SSH tunnels ──
  interface TunnelEntry { localPort: number; close: () => void }
  const activeTunnels = new Map<string, TunnelEntry>();
  function ensureTunnel(key: string, sshCfg: SshConfig, dbHost: string, dbPort: number): Promise<number> {
    const existing = activeTunnels.get(key);
    if (existing) return Promise.resolve(existing.localPort);
    return new Promise((resolve, reject) => {
      const ssh = new SshClient();
      ssh.on('ready', () => {
        const server = net.createServer((sock) => {
          ssh.forwardOut('127.0.0.1', sock.remotePort ?? 0, dbHost, dbPort, (err, stream) => {
            if (err) { console.error(`[key-tagger ssh-tunnel:${key}] forwardOut 실패 (${dbHost}:${dbPort}): ${err.message}`); sock.destroy(); return; }
            sock.pipe(stream);
            stream.pipe(sock);
          });
        });
        server.listen(0, '127.0.0.1', () => {
          const localPort = (server.address() as net.AddressInfo).port;
          const entry: TunnelEntry = { localPort, close: () => { server.close(); ssh.end(); } };
          activeTunnels.set(key, entry);
          // Forget a dropped tunnel, or the next request keeps using a dead port.
          ssh.on('close', () => { if (activeTunnels.get(key) === entry) { server.close(); activeTunnels.delete(key); } });
          resolve(localPort);
        });
        server.on('error', reject);
      });
      ssh.on('error', reject);
      try {
        ssh.connect({ host: sshCfg.host, port: parseInt(sshCfg.port) || 22, username: sshCfg.username, privateKey: readPem(sshCfg.pemPath), keepaliveInterval: 30_000, keepaliveCountMax: 3, readyTimeout: 15_000 });
      } catch (e) { reject(e); }
    });
  }
  const pendingAliasTunnels = new Map<string, Promise<number>>();
  function ensureAliasTunnel(key: string, alias: string, host: string, port: number): Promise<number> {
    const existing = activeTunnels.get(key);
    if (existing) return Promise.resolve(existing.localPort);
    const pending = pendingAliasTunnels.get(key);
    if (pending) return pending;
    const p = startAliasTunnel(alias, host, port)
      .then((t) => { activeTunnels.set(key, { localPort: t.localPort, close: t.close }); return t.localPort; })
      .finally(() => { pendingAliasTunnels.delete(key); });
    pendingAliasTunnels.set(key, p);
    return p;
  }
  function closeTunnel(key: string): void {
    const t = activeTunnels.get(key);
    if (!t) return;
    activeTunnels.delete(key);
    t.close();
  }

  // ── Channel table: core handlers plus the desktop-main ones that do not need Electron ──
  const appHandlers: Handlers = {
    'workspace:get': () => ({ path: WS.root, defaultPath: WS.root, isDev: true, needsSetup: false }),
    'db:closeTunnel': (_ctx, slot: SlotId) => { closeTunnel(slot); },
    'hermes:loadConfig': () => {
      const cfg = loadHermesConfig();
      return {
        activeId: cfg.activeId,
        logoutOnExit: cfg.logoutOnExit,
        profiles: cfg.profiles.map((p) => ({ id: p.id, name: p.name, serverUrl: p.serverUrl, hasKey: p.apiKey !== '', ssh: p.ssh, vaultPath: p.vaultPath, needsVerify: cfg.logoutOnExit && !hermesVerified.has(p.id) })),
      };
    },
    // An empty apiKey keeps the stored key; profiles left out of the list are removed with their keys.
    'hermes:saveConfig': async (_ctx, payload: any) => {
      const current = loadHermesConfig();
      const byId = new Map(current.profiles.map((p) => [p.id, p]));
      const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      const incoming: any[] = Array.isArray(payload?.profiles) ? payload.profiles.slice(0, HERMES_MAX_PROFILES) : [];
      let profiles: HermesProfile[] = incoming.map((p, i) => {
        const prev = byId.get(text(p?.id));
        return { id: text(p?.id) || newHermesProfileId(), name: text(p?.name) || `프로필 ${i + 1}`, serverUrl: text(p?.serverUrl), apiKey: text(p?.apiKey) !== '' ? text(p?.apiKey) : (prev?.apiKey ?? ''), ssh: normalizeHermesSsh(p?.ssh), vaultPath: text(p?.vaultPath) };
      });
      if (profiles.length === 0) profiles = [emptyHermesProfile('프로필 1')];
      const activeId = profiles.some((p) => p.id === payload?.activeId) ? (payload.activeId as string) : profiles[0]!.id;
      // Saved first: a failed save answers with an error and leaves connections and checks as they were (REQ-0027 review).
      await writeHermes({ activeId, logoutOnExit: payload?.logoutOnExit === true, profiles });
      const sshKey = (s: HermesSsh) => `${s.enabled}|${s.host}|${s.port}|${s.username}|${s.pemPath}|${s.alias}`;
      for (const profile of profiles) {
        const prev = byId.get(profile.id);
        if (!prev || prev.serverUrl !== profile.serverUrl || prev.apiKey !== profile.apiKey || sshKey(prev.ssh) !== sshKey(profile.ssh)) hermesVerified.delete(profile.id);
      }
      for (const id of byId.keys()) if (!profiles.some((p) => p.id === id)) hermesVerified.delete(id);
      for (const id of new Set([...current.profiles.map((p) => p.id), ...profiles.map((p) => p.id)])) closeTunnel(`hermes:${id}`);
    },
    'hermes:testConnection': async () => {
      try { await hermesGet('/api/sessions', true); return { ok: true as const }; } catch (e: unknown) { return { ok: false as const, message: e instanceof Error ? e.message : String(e) }; }
    },
    'hermes:getSessions': () => hermesGet('/api/sessions'),
    'hermes:getMessages': (_ctx, sessionId: string) => hermesGet(`/api/sessions/${encodeURIComponent(String(sessionId))}/messages`),
    'hermes:vaultTest': async () => {
      let session: VaultSession | null = null;
      try {
        session = await openVaultSession(activeHermesProfile());
        const ops = session.ops;
        const root = await ops.stat(session.root);
        if (!root.isDirectory) return { ok: false as const, message: '볼트 경로가 폴더가 아니에요' };
        let isVault = true;
        try { await ops.stat(vaultJoin(session.root, '.obsidian')); } catch { isVault = false; }
        const dir = await ensureRemoteDirs(ops, session.root, [VAULT_CED_DIR]);
        const probe = vaultJoin(dir, '.write-test');
        await ops.writeFile(probe, Buffer.from('ok'));
        await ops.unlink(probe);
        return { ok: true as const, message: isVault ? '연결과 쓰기를 확인했어요' : '쓰기는 되지만 .obsidian 폴더가 없어요. 볼트 경로가 맞는지 확인해 주세요' };
      } catch (e) { return { ok: false as const, message: describeVaultError(e) }; } finally { session?.close(); }
    },
    // Folder names only, two levels deep; note names and contents are not read.
    'hermes:vaultList': async () => {
      let session: VaultSession | null = null;
      try {
        session = await openVaultSession(activeHermesProfile());
        const ops = session.ops;
        const top = (await ops.readdir(session.root)).filter((f) => f.isDirectory);
        const tree: Array<{ name: string; children: string[] }> = [];
        for (const d of top.sort((a, b) => a.filename.localeCompare(b.filename))) {
          let children: string[] = [];
          if (!d.filename.startsWith('.')) {
            try { children = (await ops.readdir(vaultJoin(session.root, d.filename))).filter((f) => f.isDirectory && !f.filename.startsWith('.')).map((f) => f.filename).sort((a, b) => a.localeCompare(b)); } catch { children = []; }
          }
          tree.push({ name: d.filename, children });
        }
        return { ok: true as const, tree };
      } catch (e) { return { ok: false as const, message: describeVaultError(e) }; } finally { session?.close(); }
    },
    'ced:send': createCedSender({
      dataRoot: () => WS.root,
      generate: (product) => generateCed(ctx, product),
      connect: async () => {
        const profile = activeHermesProfile();
        return { ...await openVaultSession(profile), transport: profile.ssh.alias ? 'ssh-exec' as const : 'sftp' as const };
      },
      describeError: describeVaultError,
    }) as Handlers[string],
    'ced:getDir': () => ({ path: ctx.cedDir(), defaultPath: ctx.cedDir(), isDefault: true }),
  };
  // LEGACY(Lorebook · Backup·Clear, REQ-0030): the handlers stay in their files with their tests, but the page can no longer call them.
  // To bring one back, take it out of this pattern and uncomment its lines in channels.ts, runs.ts and App.tsx.
  // lorebook:getCategories/setCategories is the product list, still in use.
  const LEGACY_CHANNELS = /^(lorebook:(list|read|write|delete|newPath|getColumnComments)|backup:.+|local:clearTmp)$/;
  const handlers: Handlers = Object.fromEntries(Object.entries({ ...localHandlers, ...csvHandlers, ...lorebookHandlers, ...dbHandlers, ...keyinfoHandlers, ...appHandlers }).filter(([channel]) => !LEGACY_CHANNELS.test(channel)));

  const allowed = (req: IncomingMessage, sent: unknown) => {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${req.headers.host}` && !origins.includes(origin)) return false;
    if (typeof sent !== 'string' || sent.length !== token.length) return false;
    return timingSafeEqual(Buffer.from(sent), Buffer.from(token));
  };

  const route = (async (req, res, url) => {
    const base = '/api/key-tagger/';
    if (!url.pathname.startsWith(base)) return false;
    const rest = url.pathname.slice(base.length);
    if (req.method === 'GET' && rest === 'session') {
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://${req.headers.host}` && !origins.includes(origin)) { send(res, 403, { ok: false, error: '다른 출처의 요청' }); return true; }
      send(res, 200, { token });
      return true;
    }
    const sent = req.method === 'GET' ? url.searchParams.get('token') : req.headers['x-key-tagger-token'];
    if (!allowed(req, sent)) { req.resume(); send(res, 403, { ok: false, error: '토큰 없음 또는 다른 출처' }); return true; }

    if (req.method === 'GET' && rest === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      // A few tabs at most; the oldest stream is closed first.
      if (streams.size >= 3) { const oldest = streams.values().next().value; if (oldest) { streams.delete(oldest); oldest.end(); } }
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return true;
    }

    if (req.method === 'POST' && rest.startsWith('call/')) {
      const channel = decodeURIComponent(rest.slice('call/'.length));
      const fn = Object.prototype.hasOwnProperty.call(handlers, channel) ? handlers[channel] : undefined;
      if (!fn) { req.resume(); send(res, 404, { ok: false, error: '없는 기능입니다.' }); return true; }
      let args: unknown[] = [];
      const body = await readBody(req, MAX_JSON);
      if (body.length > 0) {
        let parsed: { args?: unknown } | null = null;
        try { parsed = JSON.parse(body.toString('utf8')); } catch { /* 400 below */ }
        if (!parsed || !Array.isArray(parsed.args)) { send(res, 400, { ok: false, error: '요청 형식이 올바르지 않습니다.' }); return true; }
        args = parsed.args;
      }
      // A dropped connection (reload) stops a running export, so a retry does not write the same files twice.
      if (channel === 'db:exportTables' || channel === 'db:exportSchemas') res.on('close', () => { if (!res.writableFinished) state.exportAborted = true; });
      try {
        const value = await fn(ctx, ...args);
        // Some channels (db:testConnection, hermes:testConnection…) return their failure as { ok: false } instead of throwing (REQ-0023 review).
        const result = value as { ok?: unknown; error?: unknown; message?: unknown } | null | undefined;
        if (result && typeof result === 'object' && result.ok === false) {
          const reason = typeof result.error === 'string' ? result.error : typeof result.message === 'string' ? result.message : '작업이 실패했습니다.';
          reportRun(res, { status: 'failed', message: reason });
        }
        send(res, 200, { ok: true, value: value === undefined ? null : value });
      } catch (e: unknown) {
        // The page reads ok:false from a 200; the run recorder needs to hear it as a failure (REQ-0023).
        reportRun(res, { status: 'failed', message: e instanceof Error ? e.message : String(e) });
        send(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }

    if (req.method === 'POST' && rest === 'upload') {
      const name = safeCsvName(url.searchParams.get('name'));
      if (!name) { req.resume(); send(res, 400, { ok: false, error: 'CSV 파일 이름이 올바르지 않습니다.' }); return true; }
      const destDir = path.join(WS.s3DownloadsRoot, 'local-downloads');
      fs.mkdirSync(destDir, { recursive: true });
      const dest = path.join(destDir, name);
      try {
        await writeBodyToFile(req, dest, MAX_UPLOAD);
        send(res, 200, { ok: true, value: { name, path: dest } });
      } catch (e) {
        res.setHeader('Connection', 'close');
        send(res, (e as { status?: number }).status ?? 500, { ok: false, error: (e as { status?: number }).status === 413 ? '파일이 너무 큽니다.' : '파일을 저장하지 못했습니다.' });
      }
      return true;
    }

    req.resume();
    send(res, 404, { ok: false, error: '없는 경로입니다.' });
    return true;
  }) as Route & { close(): void };

  route.close = () => {
    state.exportAborted = true;
    for (const [id] of activeTunnels) closeTunnel(id);
    for (const res of streams) res.end();
  };
  return route;
}

function send(res: ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

const tooLarge = () => Object.assign(new Error('too large'), { status: 413 });

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { req.removeAllListeners('data'); req.resume(); reject(tooLarge()); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Write to a temporary file and move it into place only once the whole body arrived.
function writeBodyToFile(req: IncomingMessage, dest: string, limit: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const tmp = `${dest}.part-${randomUUID()}`;
    const out = fs.createWriteStream(tmp);
    let size = 0;
    let failed = false;
    const fail = (e: Error) => { if (failed) return; failed = true; out.destroy(); fs.rm(tmp, { force: true }, () => reject(e)); };
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { req.unpipe(out); req.removeAllListeners('data'); req.resume(); fail(tooLarge()); } });
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => { if (failed) return; fs.rename(tmp, dest, (e) => (e ? fail(e) : resolve())); });
    req.pipe(out);
  });
}

// Upload names: no folder separators or forbidden characters, .csv only.
export function safeCsvName(name: string | null): string | null {
  if (!name) return null;
  const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  if (!/\.csv$/i.test(base) || base.startsWith('.') || base.length > 200) return null;
  return base;
}
