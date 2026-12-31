import { loadPolicy } from './policy.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Vault, VaultError } from './vault.ts';
import { suggestionReport } from './suggestions.ts';
import { readPins, savePins } from './pins.ts';
import { suggestions } from '@control-tower/shared/safe-room/catalog.ts';
import type { LinkEnd, RelationChoice } from '@control-tower/shared/safe-room/reasons.ts';
import { GitError, commit, pull, push, status } from './git.ts';

type Options = { root: string; origins: string[] };
const MAX_BODY = 4 * 1024 * 1024;

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new VaultError(413, '요청이 너무 큼');
    chunks.push(chunk as Buffer);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new VaultError(400, 'JSON 본문이 아님'); }
}

const text = (value: unknown, name: string) => { if (typeof value !== 'string') throw new VaultError(400, `${name}가 문자열이 아님`); return value; };

/**
 * Mounts Safe-room at /api/safe-room/*. Reads are open to the page; writes (save, new memo, Git sync)
 * need the session token and a same-origin request, like tc. The host server is the only Host check.
 */
export function mountSafeRoom({ root, origins }: Options) {
  const policy = loadPolicy(process.env.SAFE_ROOM_POLICY_FILE);
  const vault = new Vault(root);
  const token = randomBytes(24).toString('hex');
  // One Git or write operation at a time, so a save cannot land in the middle of a pull or commit.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };

  async function dispatch(req: IncomingMessage, route: string, url: URL): Promise<unknown> {
    if (req.method === 'GET') {
      if (route === '/session') return { token };
      if (route === '/index') return { notes: await vault.index(policy), policy };
      if (route === '/note') return vault.read(url.searchParams.get('path') ?? '');
      if (route === '/search') return { hits: await vault.search(url.searchParams.get('q') ?? '') };
      if (route === '/connect') return vault.connect(url.searchParams.get('q') ?? '', url.searchParams.get('from') ?? '');
      // Read-only lookups shared with the CLI (pnpm safe-room): no token needed, nothing is written.
      if (route === '/context') return vault.context(url.searchParams.get('q') ?? '', { intent: url.searchParams.get('intent') ?? undefined, limit: url.searchParams.get('limit') ?? undefined });
      if (route === '/document') return vault.document(url.searchParams.get('path') ?? '', url.searchParams.get('section') || undefined);
      if (route === '/suggestions') return suggestions(url.searchParams.get('path') ?? '', await vault.files(), [], 'adjusted', undefined, policy);
      if (route === '/reasons') return { reasons: await vault.reasons() };
      if (route === '/pins') return { pins: await readPins(root) };
      if (route === '/sync') return status(root);
      throw new VaultError(404, '없는 API');
    }
    const sent = req.headers['x-safe-room-token'];
    if (typeof sent !== 'string' || sent.length !== token.length || !timingSafeEqual(Buffer.from(sent), Buffer.from(token))) throw new VaultError(403, '토큰 없음 또는 틀림');
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${req.headers.host}` && !origins.includes(origin)) throw new VaultError(403, '다른 출처의 요청');
    if (req.method === 'PUT' && route === '/note') {
      const b = await body(req);
      const base = b.base === null ? null : text(b.base, 'base');
      return serial(() => vault.write(text(b.path, 'path'), text(b.text, 'text'), base));
    }
    if (req.method === 'POST' && route === '/suggestions') {
      const b = await body(req);
      if (!Array.isArray(b.rejected) || b.rejected.length > 500) throw new VaultError(400, '거절 목록 오류');
      if (b.version === 2) {
        const records = b.rejected.map(r => {
          if (!r || typeof r !== 'object') throw new VaultError(400, '숨김 기록 오류');
          const path = text(r.path, 'path');
          if (r.penalty === undefined) return { path };
          const proof = text(r.penalty?.proof, 'proof');
          const label = text(r.penalty?.label, 'label');
          if (!/^[a-f0-9]{64}$/.test(proof)) throw new VaultError(400, '단서 기록 오류');
          return { path, penalty: { proof, label } };
        });
        return suggestionReport(text(b.path, 'path'), await vault.files(), records, 'adjusted', policy);
      }
      const rejected = b.rejected.map(p => text(p, 'rejected'));
      return suggestions(text(b.path, 'path'), await vault.files(), rejected, 'adjusted', undefined, policy);
    }
    if (req.method === 'POST' && route === '/reason') {
      const b = await body(req);
      const end = (value: unknown, name: string): LinkEnd => {
        const e = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
        return { path: text(e.path, `${name}.path`), anchor: text(e.anchor, `${name}.anchor`), hash: e.hash === undefined ? undefined : text(e.hash, 'hash'), quote: text(e.quote, `${name}.quote`) };
      };
      const from = end(b.from, 'from'), to = end(b.to, 'to');
      if (b.choice !== undefined && (!b.choice || typeof b.choice !== 'object' || !from.hash || !to.hash))
        throw new VaultError(400, '관계 또는 원문 버전 누락');
      return serial(() => vault.addReason(text(b.reason, 'reason'), from, to, b.choice as RelationChoice | undefined));
    }
    if (req.method === 'POST' && route === '/pins') { const b = await body(req); return serial(async () => ({ pins: await savePins(root, b.path, b.pins) })); }
    if (req.method === 'POST' && route === '/rename') { const b = await body(req); return serial(() => vault.rename(text(b.path, 'path'), text(b.name, 'name'), text(b.base, 'base'))); }
    if (req.method === 'POST' && route === '/delete') { const b = await body(req); return serial(() => vault.remove(text(b.path, 'path'), text(b.base, 'base'))); }
    if (req.method === 'POST' && route === '/sync/pull') return { message: await serial(() => pull(root)) };
    if (req.method === 'POST' && route === '/sync/push') return { message: await serial(() => push(root)) };
    if (req.method === 'POST' && route === '/sync/commit') {
      const b = await body(req);
      const paths = Array.isArray(b.paths) ? b.paths.map(p => text(p, 'paths')) : [];
      return { message: await serial(() => commit(root, text(b.message, 'message'), paths)) };
    }
    throw new VaultError(405, '허용되지 않는 요청');
  }

  return async function handleSafeRoom(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== '/api/safe-room' && !url.pathname.startsWith('/api/safe-room/')) return false;
    const route = url.pathname.slice('/api/safe-room'.length);
    const json = (code: number, value: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    try {
      json(200, await dispatch(req, route, url));
      return true;
    } catch (error) {
      if (error instanceof VaultError) json(error.status, { error: error.message });
      else if (error instanceof GitError) json(409, { error: `Git: ${error.message}` });
      else json(500, { error: (error as Error).message });
      return true;
    }
  };
}
