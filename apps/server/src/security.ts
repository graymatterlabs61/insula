import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export const COOKIE = 'insula_session';

export interface SecurityOptions {
  port: number;
  devOrigin: string | null;
}

/**
 * Localhost hardening (spec section 5):
 * - Host must be localhost / 127.0.0.1 / [::1] on our port (blocks DNS rebinding). No forwarded-host trust: the
 *   Vite dev proxy rewrites Host itself.
 * - Every /api request needs the session cookie, set HttpOnly + SameSite=Strict when the app shell loads. The API
 *   check runs on the decoded path and on the matched route, so percent-encoding cannot slip past it.
 * - Requests that carry an Origin must be same-origin (or the configured dev origin).
 * - Requests that change state must also prove they come from our own page: an allowlisted Origin or
 *   Sec-Fetch-Site: same-origin. SameSite=Strict alone does not cover same-site pages on other localhost ports.
 */
export function registerSecurity(app: FastifyInstance, o: SecurityOptions): { token: string; cookieHeader: string } {
  const token = randomBytes(32).toString('hex');
  const cookieHeader = `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`;
  // Port 0 means "any free port": the allowlist is built from the bound port once the server is listening.
  let hosts = new Set<string>();
  let origins = new Set<string>();
  const allow = (port: number) => {
    hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
    origins = new Set([...hosts].map((h) => `http://${h}`));
    if (o.devOrigin) origins.add(o.devOrigin);
  };
  allow(o.port);
  let bound = o.port !== 0;
  const tokenBuf = Buffer.from(token);

  const deny = (reply: FastifyReply, code: number, message: string) => reply.code(code).send({ error: message });

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!bound) {
      const addr = app.server.address();
      if (addr && typeof addr === 'object' && addr.port) {
        allow(addr.port);
        bound = true;
      }
    }
    const host = String(req.headers.host ?? '').toLowerCase();
    if (!hosts.has(host)) return deny(reply, 403, 'Insula only answers on localhost.');

    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(String(origin))) return deny(reply, 403, 'Cross-origin request refused.');

    let path: string;
    try {
      path = decodeURIComponent(req.url.split('?')[0]).replace(/\/+/g, '/').toLowerCase();
    } catch {
      return deny(reply, 400, 'Malformed URL.');
    }
    // Session handshake for pages Insula did not serve itself (the Vite dev server). Browsers set Sec-Fetch-Site and
    // pages cannot forge it, so only a same-origin page gets a cookie; the cookie is SameSite=Strict either way.
    if (path === '/api/session' && req.method === 'GET') {
      if (req.headers['sec-fetch-site'] !== 'same-origin') return deny(reply, 403, 'Open Insula from its own address to get a session.');
      return reply.header('set-cookie', cookieHeader).code(204).send();
    }

    const route = (req.routeOptions?.url ?? '').toLowerCase();
    const isApi = path === '/api' || path.startsWith('/api/') || route.startsWith('/api');

    if (isApi) {
      const raw = String(req.headers.cookie ?? '');
      const m = raw.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
      const ok = m && timingSafeEqual(Buffer.from(m[1]), tokenBuf);
      if (!ok) return deny(reply, 401, 'Open Insula from its own address to get a session.');
    } else if (req.method === 'GET') {
      reply.header('set-cookie', cookieHeader);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const sameOrigin = (origin !== undefined && origins.has(String(origin))) || req.headers['sec-fetch-site'] === 'same-origin';
      if (!sameOrigin) return deny(reply, 403, 'Changes must come from the Insula page itself.');
    }
  });
  return { token, cookieHeader };
}
