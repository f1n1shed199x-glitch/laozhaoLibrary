/**
 * Web-Wide Book & Reading Search Proxy (shared/webSearchProxy.js)
 * Works identically on Cloudflare Pages Functions and local Node server.
 * Uses Bing public RSS search to provide real full-web discovery without API keys.
 */

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: JSON_HEADERS,
  });
}

function decodeXmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractSafeHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

export async function handleWebSearch(
  request,
  runtimeLabel = 'cloudflare-pages-functions',
) {
  const startedAt = Date.now();
  const reqUrl = new URL(request.url);
  const rawQuery = (reqUrl.searchParams.get('q') || '').trim();
  const limitRaw = Number.parseInt(reqUrl.searchParams.get('limit') || '10', 10);
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(15, limitRaw))
    : 10;

  if (!rawQuery) {
    return jsonResponse(
      {
        ok: false,
        error: { code: 'MISSING_QUERY', message: '请输入搜索关键词。' },
      },
      400,
    );
  }
  if (rawQuery.length > 120) {
    return jsonResponse(
      {
        ok: false,
        error: { code: 'QUERY_TOO_LONG', message: '搜索词过长。' },
      },
      400,
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);

  try {
    const bingUrl = `https://www.bing.com/search?format=rss&count=${limit}&q=${encodeURIComponent(rawQuery)}`;
    const upstreamStart = Date.now();
    const res = await fetch(bingUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; PersonalDigitalLibrary/1.0)',
        accept: 'application/rss+xml, application/xml, text/xml;q=0.9',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    const upstreamDurationMs = Date.now() - upstreamStart;

    if (!res.ok) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: 'UPSTREAM_HTTP_ERROR',
            message: `全网搜索引擎暂时返回异常（HTTP ${res.status}）。`,
          },
        },
        502,
      );
    }

    const xml = await res.text();
    const results = [];
    const seenUrls = new Set();
    const itemRe = /<item>([\s\S]*?)<\/item>/gi;
    let m;

    while ((m = itemRe.exec(xml)) !== null && results.length < limit) {
      const block = m[1];
      const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '';
      const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '';
      const descRaw =
        block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '';

      const url = extractSafeHttpUrl(decodeXmlEntities(linkRaw));
      const title = decodeXmlEntities(titleRaw);
      if (!url || !title || seenUrls.has(url)) continue;
      seenUrls.add(url);

      const hostname = new URL(url).hostname.replace(/^www\./i, '');
      results.push({
        id: `web:${results.length}:${hostname}`,
        title,
        url,
        hostname,
        snippet: decodeXmlEntities(descRaw) || null,
      });
    }

    return jsonResponse({
      ok: true,
      query: rawQuery,
      results,
      meta: {
        runtime: runtimeLabel,
        engine: 'bing-rss',
        upstreamDurationMs,
        totalDurationMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return jsonResponse(
      {
        ok: false,
        error: {
          code: isAbort ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR',
          message: isAbort
            ? '全网搜索响应超时，请稍后重试。'
            : '全网搜索暂时不可用。',
        },
      },
      isAbort ? 504 : 502,
    );
  } finally {
    clearTimeout(timer);
  }
}
