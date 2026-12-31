import { createServer } from "node:http";
import { createDashboard } from "./api.ts";

/**
 * Test-only: a dashboard behind its own 127.0.0.1 server. The server stands in for the
 * control-tower entrance, so it also refuses Host headers other than the local address.
 */
export function testDashboard(...args: Parameters<typeof createDashboard>) {
  const dash = createDashboard(...args);
  let port = 0;
  const server = createServer((req, res) => {
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? "")) { res.writeHead(403).end(); return; }
    dash.handle(req, res).catch((e: unknown) => { if (!res.headersSent) res.writeHead(500).end((e as Error).message); });
  });
  const listen = (want: number) => new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(want, "127.0.0.1", () => {
      const addr = server.address();
      port = typeof addr === "object" && addr ? addr.port : want;
      resolve(port);
    });
  });
  return { ...dash, server, listen };
}
