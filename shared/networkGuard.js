/**
 * Unified Controlled Network Security Layer (shared/networkGuard.js)
 * Compatible with Cloudflare Pages Functions (Web Standard APIs only — zero Node built-ins)
 * and local Node dev server via server.ts (which may supply an optional `dnsCheck` hook).
 *
 * Enforces:
 * - Only http: / https: protocols, standard ports (80 / 443), no embedded credentials
 * - Strict blocking of loopback, private RFC1918, link-local / cloud metadata, multicast,
 *   reserved IPs, all raw IPv4/IPv6/decimal/hex IP literals, and internal hostnames
 * - Safe manual redirect handling (max 3 hops) re-validating every redirect target
 * - Strict timeout (12s), response size cap (2 MB), and HTML-only Content-Type enforcement
 * - Zero cookie or Authorization header forwarding
 */

export const CLIPPER_TIMEOUT_MS = 12000;
export const CLIPPER_MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
export const CLIPPER_MAX_REDIRECTS = 3;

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

/**
 * Checks whether an IPv4 string belongs to loopback, private, link-local,
 * carrier-grade NAT, multicast, broadcast, or reserved space.
 */
export function isPrivateOrReservedIpv4(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return true;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;

  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && nums[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && nums[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && nums[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && nums[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

/**
 * Checks whether an IPv6 string belongs to loopback, link-local, unique-local,
 * unspecified, multicast, or IPv4-mapped private space.
 */
export function isPrivateOrReservedIpv6(ip) {
  const lower = String(ip || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true; // fe80::/10 link-local
  }
  if (lower.startsWith('fc') || lower.startsWith('fd')) {
    return true; // fc00::/7 unique local
  }
  if (lower.startsWith('ff')) {
    return true; // multicast
  }
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice(7);
    if (mapped.includes('.')) {
      return isPrivateOrReservedIpv4(mapped);
    }
    return true;
  }
  return false;
}

/**
 * Checks whether a hostname looks like a raw IP literal (dotted IPv4, IPv6,
 * pure integer IP, hex IP, or octal IP).
 */
function isIpLiteralHostname(hostname) {
  if (!hostname) return true;
  if (hostname.includes(':') || hostname.startsWith('[') || hostname.endsWith(']')) {
    return true;
  }
  // Pure decimal / hex / octal single-label numeric host (e.g. 2130706433, 0x7f000001)
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(hostname)) {
    return true;
  }
  // Dotted numeric host (IPv4 or octal/hex IPv4)
  const labels = hostname.split('.');
  if (labels.every((l) => /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(l))) {
    return true;
  }
  return false;
}

/**
 * Validate a user-supplied URL for safe outbound public web fetching.
 */
export function validatePublicWebUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'MISSING_URL',
      message: '请输入需要采集书目信息的网页地址（URL）。',
    };
  }

  if (trimmed.length > 2048) {
    return {
      ok: false,
      code: 'URL_TOO_LONG',
      message: '网页地址长度超过 2048 字符限制。',
    };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      code: 'INVALID_URL_FORMAT',
      message: '请输入有效的 http:// 或 https:// 网页地址。',
    };
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return {
      ok: false,
      code: 'DISALLOWED_PROTOCOL',
      message: `仅支持 http:// 与 https:// 公开网页协议，已拒绝 ${parsed.protocol}。`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'CREDENTIALS_IN_URL_BLOCKED',
      message: '禁止在网址中包含账号或密码信息。',
    };
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    return {
      ok: false,
      code: 'DISALLOWED_PORT',
      message: `出于安全限制，仅允许访问标准网页端口（80 / 443），已拦截端口 ${parsed.port}。`,
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!hostname || hostname.length > 253 || !VALID_HOSTNAME_RE.test(hostname)) {
    return {
      ok: false,
      code: 'INVALID_HOSTNAME',
      message: '网址中的域名格式不合法。',
    };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    return {
      ok: false,
      code: 'PRIVATE_HOST_BLOCKED',
      message: '禁止采集本机、局域网或内部网络地址。',
    };
  }

  if (isIpLiteralHostname(hostname)) {
    return {
      ok: false,
      code: 'IP_LITERAL_BLOCKED',
      message: '出于安全限制，不支持直接通过 IP 地址采集，请使用公开网站域名。',
    };
  }

  const labels = hostname.split('.').filter(Boolean);
  if (labels.length < 2) {
    return {
      ok: false,
      code: 'SINGLE_LABEL_HOST_BLOCKED',
      message: '请输入包含完整公开域名的网址（不支持内网主机名）。',
    };
  }

  const tld = labels[labels.length - 1];
  if (!PUBLIC_TLD_RE.test(tld)) {
    return {
      ok: false,
      code: 'INVALID_TLD',
      message: '目标域名的顶级域名不合法。',
    };
  }

  // Strip fragment before server fetch
  parsed.hash = '';
  return {
    ok: true,
    url: parsed.toString(),
    hostname,
  };
}

/**
 * Safely fetch a public HTML webpage with timeout, redirect validation,
 * HTML-only Content-Type check, and 2 MB byte limit.
 */
export async function safeFetchPublicHtml(rawUrl, options = {}) {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs || CLIPPER_TIMEOUT_MS;
  const maxBytes = options.maxBytes || CLIPPER_MAX_HTML_BYTES;
  const maxRedirects = options.maxRedirects ?? CLIPPER_MAX_REDIRECTS;
  const dnsCheck = typeof options.dnsCheck === 'function' ? options.dnsCheck : null;

  const initialCheck = validatePublicWebUrl(rawUrl);
  if (!initialCheck.ok) {
    return {
      ok: false,
      stage: 'url_validation',
      code: initialCheck.code,
      message: initialCheck.message,
      detail: null,
      upstreamStatus: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let currentUrl = initialCheck.url;
    let currentHost = initialCheck.hostname;
    let res = null;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (dnsCheck) {
        const dnsResult = await dnsCheck(currentHost);
        if (!dnsResult.ok) {
          return {
            ok: false,
            stage: 'url_validation',
            code: dnsResult.code || 'PRIVATE_DNS_RESOLVED',
            message:
              dnsResult.message || '目标域名解析到了受限的内网或回环地址，已安全拦截。',
            detail: dnsResult.detail || currentHost,
            upstreamStatus: null,
            durationMs: Date.now() - startedAt,
          };
        }
      }

      res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent':
            'PersonalDigitalLibrary/1.0 (CloudflarePagesFunctions; PublicMetadataClipper)',
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) break;
        if (hop === maxRedirects) {
          return {
            ok: false,
            stage: 'upstream_request',
            code: 'TOO_MANY_REDIRECTS',
            message: `目标网页重定向次数超过限制（最多 ${maxRedirects} 次），已中止采集。`,
            detail: `Status ${res.status}`,
            upstreamStatus: res.status,
            durationMs: Date.now() - startedAt,
          };
        }

        let resolvedRedirect;
        try {
          resolvedRedirect = new URL(location, currentUrl).toString();
        } catch {
          return {
            ok: false,
            stage: 'upstream_request',
            code: 'INVALID_REDIRECT_URL',
            message: '目标网页返回了无效的重定向地址。',
            detail: location.slice(0, 120),
            upstreamStatus: res.status,
            durationMs: Date.now() - startedAt,
          };
        }

        const redirectCheck = validatePublicWebUrl(resolvedRedirect);
        if (!redirectCheck.ok) {
          return {
            ok: false,
            stage: 'url_validation',
            code: 'UNSAFE_REDIRECT_BLOCKED',
            message: `目标网页试图重定向至受限地址（${redirectCheck.message}），已安全拦截。`,
            detail: redirectCheck.code,
            upstreamStatus: res.status,
            durationMs: Date.now() - startedAt,
          };
        }

        currentUrl = redirectCheck.url;
        currentHost = redirectCheck.hostname;
        continue;
      }

      break;
    }

    if (!res) {
      return {
        ok: false,
        stage: 'upstream_request',
        code: 'EMPTY_UPSTREAM_RESPONSE',
        message: '未收到目标网站响应。',
        detail: null,
        upstreamStatus: null,
        durationMs: Date.now() - startedAt,
      };
    }

    if (res.status === 401 || res.status === 403 || res.status === 429) {
      return {
        ok: false,
        stage: 'upstream_access_denied',
        code: `UPSTREAM_HTTP_${res.status}`,
        message:
          res.status === 429
            ? '目标网站当前触发访问频率限制（HTTP 429），请稍后再试。'
            : `目标网站拒绝公开抓取或需要登录验证（HTTP ${res.status}），本站不绕过认证或反爬校验。`,
        detail: `HTTP ${res.status}`,
        upstreamStatus: res.status,
        durationMs: Date.now() - startedAt,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        stage: 'upstream_http_error',
        code: 'UPSTREAM_HTTP_ERROR',
        message: `目标网页返回异常状态码（HTTP ${res.status}）。`,
        detail: `HTTP ${res.status} ${res.statusText || ''}`.trim(),
        upstreamStatus: res.status,
        durationMs: Date.now() - startedAt,
      };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isHtml =
      contentType.includes('text/html') ||
      contentType.includes('application/xhtml+xml');
    if (!isHtml) {
      return {
        ok: false,
        stage: 'content_type_rejected',
        code: 'NON_HTML_CONTENT_TYPE',
        message:
          '该链接返回的不是公开 HTML 网页（不支持直接抓取二进制文件或接口数据），请粘贴图书详情网页链接。',
        detail: contentType || 'missing content-type',
        upstreamStatus: res.status,
        durationMs: Date.now() - startedAt,
      };
    }

    // Stream-read with strict byte cap
    const reader = res.body?.getReader();
    let chunks = [];
    let totalBytes = 0;

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          // Still parse the prefix if we already have substantial HTML (<head> + top metadata)
          if (totalBytes - value.byteLength >= 64 * 1024) {
            break;
          }
          return {
            ok: false,
            stage: 'response_too_large',
            code: 'RESPONSE_TOO_LARGE',
            message: `目标网页体积超过 ${Math.round(maxBytes / (1024 * 1024))} MB 限制，已中止读取。`,
            detail: `Exceeded ${maxBytes} bytes`,
            upstreamStatus: res.status,
            durationMs: Date.now() - startedAt,
          };
        }
        chunks.push(value);
      }
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      totalBytes = buf.byteLength;
      if (totalBytes > maxBytes) {
        chunks = [buf.slice(0, maxBytes)];
        totalBytes = maxBytes;
      } else {
        chunks = [buf];
      }
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    // Detect charset from header or meta charset (UTF-8 / GB18030 / GBK)
    let charset = 'utf-8';
    const headerCharsetMatch = contentType.match(/charset=([a-z0-9_-]+)/i);
    if (headerCharsetMatch) {
      charset = headerCharsetMatch[1].toLowerCase();
    } else {
      const headAscii = new TextDecoder('latin1').decode(merged.slice(0, 4096));
      const metaCharset =
        headAscii.match(/<meta[^>]+charset=["']?([a-z0-9_-]+)/i)?.[1] ||
        headAscii.match(/charset=([a-z0-9_-]+)/i)?.[1];
      if (metaCharset) {
        charset = metaCharset.toLowerCase();
      }
    }

    let html;
    try {
      const normalizedCharset =
        charset === 'gb2312' || charset === 'gbk' ? 'gb18030' : charset;
      html = new TextDecoder(normalizedCharset, { fatal: false }).decode(merged);
    } catch {
      html = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    }

    const xFrameOptions = (res.headers.get('x-frame-options') || '').trim() || null;
    const cspHeader = res.headers.get('content-security-policy') || '';
    const frameAncestorsMatch = cspHeader.match(/frame-ancestors\s+([^;]+)/i);
    const cspFrameAncestors = frameAncestorsMatch
      ? frameAncestorsMatch[1].trim()
      : null;

    return {
      ok: true,
      finalUrl: currentUrl,
      hostname: currentHost,
      html,
      contentType,
      xFrameOptions,
      cspFrameAncestors,
      responseBytes: totalBytes,
      upstreamStatus: res.status,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      stage: isAbort ? 'upstream_timeout' : 'upstream_request',
      code: isAbort ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_NETWORK_ERROR',
      message: isAbort
        ? `读取目标网页超时（超过 ${timeoutMs / 1000} 秒），请确认网址可公开访问后重试。`
        : '无法连接到目标网页服务器，请检查网址是否正确或网站是否允许公开访问。',
      detail: err instanceof Error ? err.message : String(err),
      upstreamStatus: null,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}
