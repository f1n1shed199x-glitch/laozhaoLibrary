import {
  createSignedSessionToken,
  parseCookies,
  SESSION_COOKIE_NAME,
  timingSafeEqualStr,
  verifySignedSessionToken,
} from './security';
import { BrowserSessionDO } from './sessionDO';
import type { Env } from './types';
import { renderLabHtml } from './ui';

export { BrowserSessionDO };

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function withSecurityHeaders(
  response: Response,
  extraHeaders?: Record<string, string>,
): Response {
  const next = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    next.set(k, v);
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      next.set(k, v);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: next,
  });
}

function jsonError(code: string, message: string, status: number): Response {
  return withSecurityHeaders(
    new Response(JSON.stringify({ ok: false, error: { code, message } }), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    }),
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // 1. Standalone Test Console UI (isolated from formal reader)
    if (url.pathname === '/' && request.method === 'GET') {
      const requiresAccessKey = Boolean(env.LAB_ACCESS_KEY);
      return withSecurityHeaders(
        new Response(renderLabHtml(requiresAccessKey), {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      );
    }

    // 2. Authenticated & Per-User Isolated Browser Run Session APIs
    if (url.pathname.startsWith('/api/lab/')) {
      if (env.LAB_ACCESS_KEY) {
        const providedKey = (request.headers.get('x-lab-key') || '').trim();
        if (!providedKey || !timingSafeEqualStr(providedKey, env.LAB_ACCESS_KEY)) {
          return jsonError(
            'UNAUTHORIZED',
            '访问口令无效或未提供，请先输入已配置的 LAB_ACCESS_KEY。',
            401,
          );
        }
      }

      const signingSecret =
        env.SESSION_SIGNING_SECRET ||
        env.LAB_ACCESS_KEY ||
        'dev-local-ephemeral-signing-key-replace-in-prod';

      const cookies = parseCookies(request.headers.get('cookie'));
      let userSessionId = await verifySignedSessionToken(
        cookies[SESSION_COOKIE_NAME],
        signingSecret,
      );

      let setCookieHeader: string | undefined;
      if (!userSessionId) {
        userSessionId = crypto.randomUUID();
        const signed = await createSignedSessionToken(
          userSessionId,
          signingSecret,
        );
        const isHttps = url.protocol === 'https:';
        setCookieHeader = `${SESSION_COOKIE_NAME}=${signed}; Path=/; HttpOnly; SameSite=Strict${
          isHttps ? '; Secure' : ''
        }; Max-Age=86400`;
      }

      // Strictly map each verified user session ID to its own isolated Durable Object
      const doId = env.BROWSER_SESSION_DO.idFromName(userSessionId);
      const stub = env.BROWSER_SESSION_DO.get(doId);

      const subPath = url.pathname.slice('/api/lab'.length);
      const forwardReq = new Request(`https://session.internal${subPath}`, {
        method: request.method,
        headers: {
          'content-type': request.headers.get('content-type') || 'application/json',
          accept: 'application/json',
        },
        body:
          request.method === 'GET' || request.method === 'HEAD'
            ? undefined
            : await request.text(),
      });

      const doRes = await stub.fetch(forwardReq);
      return withSecurityHeaders(
        doRes,
        setCookieHeader ? { 'set-cookie': setCookieHeader } : undefined,
      );
    }

    return jsonError('NOT_FOUND', '未找到请求的测试实验室路径。', 404);
  },
};
