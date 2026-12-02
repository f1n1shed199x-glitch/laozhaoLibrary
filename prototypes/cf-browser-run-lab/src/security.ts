/**
 * Security & Isolation Layer for Cloudflare Browser Run Lab
 * - Strict SSRF URL validation (blocks localhost, RFC1918, link-local/metadata, raw IPs, non-http/https)
 * - Timing-safe LAB_ACCESS_KEY verification
 * - HMAC-SHA256 HttpOnly per-user session token signing/verification
 * - Strict redaction so passwords, CDP endpoints, API tokens, and raw cookies never leak
 */

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_PORTS = new Set(['', '80', '443']);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.lan',
  '.home',
  '.home.arpa',
  '.intranet',
  '.corp',
  '.arpa',
];

const PUBLIC_TLD_RE = /^[a-z]{2,63}$|^xn--[a-z0-9-]{2,59}$/i;
const VALID_HOSTNAME_RE = /^[a-z0-9.-]+$/i;

function isIpLiteralHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (
    hostname.includes(':') ||
    hostname.startsWith('[') ||
    hostname.endsWith(']')
  ) {
    return true;
  }
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(hostname)) {
    return true;
  }
  const labels = hostname.split('.');
  if (labels.every((l) => /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(l))) {
    return true;
  }
  return false;
}

export function validatePublicTargetUrl(
  rawUrl: string,
): { ok: true; url: string; hostname: string } | { ok: false; code: string; message: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, code: 'MISSING_URL', message: '请输入要测试的公开网站 URL。' };
  }
  if (trimmed.length > 2048) {
    return { ok: false, code: 'URL_TOO_LONG', message: 'URL 长度超过 2048 字符限制。' };
  }

  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, code: 'INVALID_URL', message: 'URL 格式不合法。' };
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return {
      ok: false,
      code: 'DISALLOWED_PROTOCOL',
      message: `仅允许 http:// 或 https:// 协议，已拒绝 ${parsed.protocol}。`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'CREDENTIALS_IN_URL',
      message: '禁止在 URL 中携带账号或密码。',
    };
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    return {
      ok: false,
      code: 'DISALLOWED_PORT',
      message: `出于安全策略，仅允许标准网页端口 80 / 443，已拦截端口 ${parsed.port}。`,
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!hostname || hostname.length > 253 || !VALID_HOSTNAME_RE.test(hostname)) {
    return { ok: false, code: 'INVALID_HOSTNAME', message: '域名格式不合法。' };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_SUFFIXES.some((s) => hostname.endsWith(s))
  ) {
    return {
      ok: false,
      code: 'PRIVATE_HOST_BLOCKED',
      message: '禁止访问本机、局域网或云元数据地址。',
    };
  }

  if (isIpLiteralHostname(hostname)) {
    return {
      ok: false,
      code: 'IP_LITERAL_BLOCKED',
      message: '禁止直接访问裸 IP 地址，请使用公开网站域名。',
    };
  }

  const labels = hostname.split('.').filter(Boolean);
  if (labels.length < 2 || !PUBLIC_TLD_RE.test(labels[labels.length - 1])) {
    return {
      ok: false,
      code: 'INVALID_PUBLIC_DOMAIN',
      message: '请输入包含完整公开顶级域名的网址。',
    };
  }

  return { ok: true, url: parsed.toString(), hostname };
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < ab.byteLength; i += 1) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

async function computeHmacHex(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return toHex(sig);
}

export const SESSION_COOKIE_NAME = 'cf_br_lab_sid';

export async function createSignedSessionToken(
  sessionId: string,
  secret: string,
): Promise<string> {
  const sig = await computeHmacHex(secret, sessionId);
  return `${sessionId}.${sig}`;
}

export async function verifySignedSessionToken(
  token: string | null | undefined,
  secret: string,
): Promise<string | null> {
  if (!token) return null;
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  const sessionId = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!/^[a-f0-9-]{16,64}$/i.test(sessionId)) return null;
  if (!/^[a-f0-9]{64}$/i.test(providedSig)) return null;
  const expectedSig = await computeHmacHex(secret, sessionId);
  return timingSafeEqualStr(providedSig, expectedSig) ? sessionId : null;
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export function sanitizeErrorMessage(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw || '未知错误');
  return msg
    .replace(/wss?:\/\/[^\s'"]+/gi, '[CDP_ENDPOINT_REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [TOKEN_REDACTED]')
    .replace(/(cookie|password|passwd|token|authorization)=[^&\s;]+/gi, '$1=[REDACTED]')
    .slice(0, 260);
}
