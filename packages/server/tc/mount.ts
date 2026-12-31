import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { loadConfig } from './config.ts';
import { providers, withKeyFile } from './providers.ts';
import { createDashboard, type Dashboard, type DashboardOptions } from './api.ts';
import { addBook, BookError, focusBook, focused, listBooks, removeBook } from './books.ts';

/** key: the service-account key from the central settings (REQ-0027); when given it wins over the config file and the environment. */
type Options = { trace?: DashboardOptions["trace"]; configPath: string; origins: string[]; key?: () => Promise<{ key?: string; preferEnv: boolean }> };

/**
 * Mounts the tc workbench API at /api/tc/* on the control-tower server. tc keeps its own guards
 * (token, Origin, sheet protection, conflicts, append-only history); the host server is the only Host check.
 * The dashboard serves the focused TC document; switching builds it again with the same token.
 */
export function mountTc({ configPath, origins, trace, key }: Options) {
  const token = randomBytes(24).toString('hex');
  let dashboard: Promise<{ dash: Dashboard; book: string } | null> | null = null;
  const load = () => dashboard ??= access(configPath).then(async () => {
    const book = await focused(configPath);
    const cfg = await loadConfig(book.configPath);
    const saved = await key?.();
    withKeyFile(cfg, saved?.key, saved?.preferEnv);
    return { dash: createDashboard(cfg, providers(cfg), { configPath: book.configPath, origins, trace, token }), book: book.id };
  }, () => null).catch(error => { dashboard = null; throw error; });
  return async function handleTc(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== '/api/tc' && !url.pathname.startsWith('/api/tc/')) return false;
    const json = (code: number, value: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    let loaded: Awaited<ReturnType<typeof load>>;
    try { loaded = await load(); } catch (error) { json(503, { error: `TC 설정을 읽지 못했습니다: ${(error as Error).message}` }); return true; }
    if (url.pathname === '/api/tc/session') {
      if (req.method !== 'GET') { res.writeHead(405).end(); return true; }
      // Same-origin only in practice: no CORS headers, and the host server rejects foreign Host names.
      json(200, loaded ? { configured: true, token, api: '/api/tc' } : { configured: false });
      return true;
    }
    if (!loaded) { json(404, { error: 'data/tc/tc-to-json.config.json이 없습니다.' }); return true; }
    if (url.pathname === '/api/tc/books') {
      const origin = req.headers.origin;
      if (req.headers['x-tc2j-token'] !== token || (origin !== undefined && origin !== `http://${req.headers.host}` && !origins.includes(origin))) { json(403, { error: '토큰 없음·틀림 또는 다른 출처' }); return true; }
      try {
        if (req.method === 'POST') {
          if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new BookError('application/json만 받음', 415);
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req as AsyncIterable<Buffer>) { if ((size += chunk.length) > 10_000) throw new BookError('요청이 너무 큼', 413); chunks.push(chunk); }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { action?: unknown; id?: unknown; url?: unknown; name?: unknown; sheet?: unknown };
          if (body.action === 'add') await addBook(configPath, body);
          else if (body.action === 'focus') { await focusBook(configPath, body.id); dashboard = null; }
          else if (body.action === 'remove') { await removeBook(configPath, body.id); dashboard = null; }
          else throw new BookError('action: add·focus·remove');
        } else if (req.method !== 'GET') { res.writeHead(405).end(); return true; }
        json(200, { books: await listBooks(configPath) });
      } catch (error) { json(error instanceof BookError ? error.status : 500, { error: (error as Error).message }); }
      return true;
    }
    // A page still showing another document must not write into this one.
    const shown = req.headers['x-tc-book'];
    if (typeof shown === 'string' && shown !== loaded.book) { json(409, { error: '다른 창에서 TC 선택이 바뀌었습니다. 새로고침해 주세요.' }); return true; }
    req.url = '/api' + url.pathname.slice('/api/tc'.length) + url.search;
    await loaded.dash.handle(req, res);
    return true;
  };
}
