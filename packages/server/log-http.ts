import { timingSafeEqual, createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

// The /api/logs routes live in app.ts (Fastify, REQ-0023); this Bearer check is shared with api-factory.
/** Machine-to-machine Bearer check; hashing first keeps the comparison constant-length. */
export function bearerOk(req: IncomingMessage, token: string): boolean {
  const expected = createHash('sha256').update(`Bearer ${token}`).digest();
  const given = createHash('sha256').update(req.headers.authorization ?? '').digest();
  return timingSafeEqual(expected, given);
}
