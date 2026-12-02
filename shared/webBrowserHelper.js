/**
 * Universal Webpage Browser Helper (shared/webBrowserHelper.js)
 * Compatible with Cloudflare Pages Functions (Web Standard APIs only) & local Node dev server.
 *
 * Purpose:
 * - Supports ANY public website (not limited to book catalogs or Schema.org pages)
 * - Detects iframe embeddability (X-Frame-Options / CSP frame-ancestors)
 * - Detects native HTML <form> search boxes (GET forms) so users can search inside the site
 * - Extracts clean, universal readable text blocks (headings, paragraphs, quotes) for reader mode
 *   and optional one-click saving to the local bookshelf
 * - Extracts navigable content links & pagination links (next/prev/page numbers) so users can
 *   browse and paginate even on sites that disallow iframe embedding
 *
 * Security:
 * - Strictly relies on safeFetchPublicHtml (networkGuard.js): blocks localhost/private IPs/metadata,
 *   enforces http/https only, caps response size (2 MB) & timeout (12s), never forwards cookies/auth.
 * - NEVER returns raw untrusted HTML or executable scripts to the browser. All returned fields are
 *   decoded plain text and validated http/https URLs.
 */

import { safeFetchPublicHtml } from './networkGuard.js';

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

function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function cleanText(raw) {
  return decodeHtmlEntities(String(raw || '').replace(/<[^>]+>/g, ' '))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanInlineText(raw) {
  return cleanText(raw).replace(/\s+/g, ' ').trim();
}

function parseAttributes(tagStr) {
  const attrs = {};
  const attrRe =
    /([a-z0-9:_-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;
  let m;
  while ((m = attrRe.exec(tagStr)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function resolveHttpUrl(rawHref, baseUrl) {
  if (!rawHref) return null;
  const trimmed = String(rawHref).trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.toLowerCase().startsWith('javascript:') ||
    trimmed.toLowerCase().startsWith('mailto:') ||
    trimmed.toLowerCase().startsWith('tel:') ||
    trimmed.toLowerCase().startsWith('data:')
  ) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function evaluateEmbeddability(xFrameOptions, cspFrameAncestors) {
  if (cspFrameAncestors) {
    const lower = cspFrameAncestors.toLowerCase();
    if (
      lower.includes("'none'") ||
      lower.includes("'self'") ||
      (!lower.includes('*') && !lower.includes('https:'))
    ) {
      return {
        canEmbedIframe: false,
        embedBlockedReason: `该网站设置了 CSP frame-ancestors (${cspFrameAncestors.slice(0, 60)})，浏览器不允许在其他网页中直接内嵌展示。`,
      };
    }
  }

  if (xFrameOptions) {
    const upper = xFrameOptions.toUpperCase();
    if (upper.includes('DENY') || upper.includes('SAMEORIGIN')) {
      return {
        canEmbedIframe: false,
        embedBlockedReason: `该网站返回了 X-Frame-Options: ${xFrameOptions}，浏览器会拦截内嵌显示。`,
      };
    }
  }

  return {
    canEmbedIframe: true,
    embedBlockedReason: null,
  };
}

function extractTitleAndMeta(html) {
  let title = '';
  const ogTitle = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
  )?.[1];
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  title = cleanInlineText(titleTag || ogTitle || '');

  const description = cleanInlineText(
    html.match(
      /<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i,
    )?.[1] || '',
  );

  const author = cleanInlineText(
    html.match(
      /<meta[^>]+name=["'](?:author|citation_author|dc\.creator)["'][^>]+content=["']([^"']+)["']/i,
    )?.[1] || '',
  );

  return {
    title: title || '未命名网页',
    description: description || null,
    author: author || null,
  };
}

/**
 * Detect GET search forms present on the webpage so users can run the site's
 * own search directly from our built-in browser toolbar even when iframe is blocked.
 */
function extractSearchForms(html, baseUrl) {
  const forms = [];
  const seenKeys = new Set();
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let m;

  while ((m = formRe.exec(html)) !== null && forms.length < 4) {
    const formAttrs = parseAttributes(m[1] || '');
    const innerHtml = m[2] || '';
    const method = (formAttrs.method || 'get').toLowerCase();
    // Only support safe idempotent GET search forms (never blindly forge POST mutations)
    if (method !== 'get') continue;

    const actionUrl = resolveHttpUrl(formAttrs.action || baseUrl, baseUrl);
    if (!actionUrl) continue;

    const inputRe = /<input\b([^>]*)>/gi;
    let im;
    let queryParam = null;
    let placeholder = null;
    const hiddenParams = {};

    while ((im = inputRe.exec(innerHtml)) !== null) {
      const iAttrs = parseAttributes(im[1] || '');
      const type = (iAttrs.type || 'text').toLowerCase();
      const name = (iAttrs.name || '').trim();
      if (!name) continue;

      if (type === 'hidden') {
        if (Object.keys(hiddenParams).length < 8) {
          hiddenParams[name] = iAttrs.value || '';
        }
        continue;
      }

      if (type === 'search' || type === 'text' || type === '') {
        const looksLikeSearch =
          type === 'search' ||
          /search|query|^q$|^s$|^k$|^kw$|^wd$|^word$|keyword|term|find|title|key/i.test(
            name,
          ) ||
          /搜|查|search|find|query/i.test(
            `${iAttrs.placeholder || ''} ${iAttrs['aria-label'] || ''} ${formAttrs.role || ''} ${formAttrs.class || ''} ${formAttrs.id || ''}`,
          );
        if (!queryParam || looksLikeSearch) {
          queryParam = name;
          placeholder =
            cleanInlineText(iAttrs.placeholder || iAttrs['aria-label'] || '') ||
            null;
          if (looksLikeSearch) break;
        }
      }
    }

    if (!queryParam) continue;
    const dedupeKey = `${actionUrl}::${queryParam}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    forms.push({
      actionUrl,
      queryParam,
      placeholder: placeholder || '在当前网站内搜索…',
      hiddenParams,
    });
  }

  return forms;
}

/**
 * Strip noisy layout chrome (scripts, styles, nav, header, footer, aside)
 * and extract clean, website-agnostic readable content blocks.
 */
function extractReadableBlocks(html) {
  let working = String(html || '');

  // Prefer <main> or <article> when substantial content exists inside
  const mainMatch =
    working.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ||
    working.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ||
    working.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ||
    working;

  if (cleanText(mainMatch).length >= 160) {
    working = mainMatch;
  } else {
    const bodyMatch = working.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1];
    if (bodyMatch) working = bodyMatch;
  }

  working = working
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<template\b[\s\S]*?<\/template>/gi, ' ')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const blocks = [];
  const blockRe =
    /<(h[1-4]|p|blockquote|li|pre)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  let totalChars = 0;

  while ((m = blockRe.exec(working)) !== null && blocks.length < 220 && totalChars < 60000) {
    const tag = m[1].toLowerCase();
    const rawInner = m[2] || '';

    // Skip blocks that are almost purely tiny nav links
    const text = cleanText(rawInner.replace(/<br\s*\/?>/gi, '\n'));
    if (!text) continue;
    if (tag === 'li' && text.length < 18) continue;
    if (tag === 'p' && text.length < 8) continue;

    let type = 'paragraph';
    let level;
    if (tag.startsWith('h')) {
      type = 'heading';
      level = Number.parseInt(tag.slice(1), 10) || 2;
    } else if (tag === 'blockquote') {
      type = 'quote';
    } else if (tag === 'li') {
      type = 'list-item';
    }

    blocks.push(
      level !== undefined ? { type, level, text } : { type, text },
    );
    totalChars += text.length;
  }

  // Fallback for sites using <div> + <br> instead of <p>
  if (blocks.length < 3) {
    const fallbackText = cleanText(
      working
        .replace(/<(?:nav|header|footer|aside)\b[\s\S]*?<\/(?:nav|header|footer|aside)>/gi, ' ')
        .replace(/<(?:br|div|section|tr)\b[^>]*>/gi, '\n'),
    );
    const lines = fallbackText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 12)
      .slice(0, 120);
    for (const line of lines) {
      blocks.push({ type: 'paragraph', text: line });
      totalChars += line.length;
      if (totalChars >= 50000) break;
    }
  }

  return { blocks, totalChars };
}

const PAGINATION_LABEL_RE =
  /^(?:上一页|下一页|上页|下页|首页|尾页|前页|后页|prev|previous|next|older|newer|first|last|‹|›|«|»|←|→|\d{1,3})$/i;
const PAGINATION_URL_RE =
  /[?&](?:page|p|pg|pn|offset|start|pageNo|currentPage)=|\/page\/\d+/i;

/**
 * Extract navigable links and pagination controls from ANY webpage so users
 * can click results, jump to chapters/pages, and paginate inside reader mode.
 */
function extractLinksAndPagination(html, baseUrl) {
  const cleanedHtml = String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const baseHost = new URL(baseUrl).hostname.toLowerCase();
  const links = [];
  const paginationLinks = [];
  const seenUrls = new Set([baseUrl]);
  const seenPaginationUrls = new Set();

  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;

  while ((m = linkRe.exec(cleanedHtml)) !== null) {
    const attrs = parseAttributes(m[1] || '');
    const url = resolveHttpUrl(attrs.href, baseUrl);
    if (!url) continue;

    const label = cleanInlineText(
      m[2] || attrs.title || attrs['aria-label'] || '',
    );
    if (!label || label.length > 160) continue;

    const rel = (attrs.rel || '').toLowerCase();
    const isPagination =
      rel === 'next' ||
      rel === 'prev' ||
      PAGINATION_LABEL_RE.test(label) ||
      (PAGINATION_URL_RE.test(url) && label.length <= 24);

    if (isPagination) {
      if (!seenPaginationUrls.has(url) && paginationLinks.length < 16) {
        seenPaginationUrls.add(url);
        paginationLinks.push({ label, url });
      }
      continue;
    }

    if (seenUrls.has(url)) continue;
    // Filter out ultra-short utility chrome labels when we already have plenty of links
    if (label.length < 2) continue;
    seenUrls.add(url);

    let sameHost = false;
    try {
      sameHost = new URL(url).hostname.toLowerCase() === baseHost;
    } catch {
      sameHost = false;
    }

    links.push({
      label,
      url,
      sameHost,
    });

    if (links.length >= 100) break;
  }

  // Prioritize meaningful longer links (search results, chapters, articles) first
  const sortedLinks = [...links].sort((a, b) => {
    const aScore = (a.sameHost ? 10 : 0) + (a.label.length >= 6 ? 15 : 0);
    const bScore = (b.sameHost ? 10 : 0) + (b.label.length >= 6 ? 15 : 0);
    return bScore - aScore;
  });

  return {
    links: sortedLinks.slice(0, 60),
    paginationLinks,
  };
}

export async function handleWebBrowseRequest(
  request,
  runtimeLabel = 'cloudflare-pages-functions',
  options = {},
) {
  const startedAt = Date.now();
  const method = (request.method || 'GET').toUpperCase();

  if (method !== 'GET' && method !== 'POST') {
    return jsonResponse(
      {
        ok: false,
        stage: 'parameter_validation',
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: '仅支持 GET 或 POST 请求。',
          detail: method,
          upstreamStatus: null,
        },
      },
      405,
    );
  }

  let targetUrl = '';
  if (method === 'GET') {
    const reqUrl = new URL(request.url);
    targetUrl = (reqUrl.searchParams.get('url') || '').trim();
  } else {
    try {
      const body = await request.json();
      targetUrl = typeof body?.url === 'string' ? body.url.trim() : '';
    } catch {
      return jsonResponse(
        {
          ok: false,
          stage: 'parameter_validation',
          error: {
            code: 'INVALID_JSON_BODY',
            message: '请求体必须为合法 JSON，且包含 url 字段。',
            detail: null,
            upstreamStatus: null,
          },
        },
        400,
      );
    }
  }

  const fetched = await safeFetchPublicHtml(targetUrl, {
    dnsCheck: options.dnsCheck,
  });

  if (!fetched.ok) {
    const statusMap = {
      url_validation: 400,
      content_type_rejected: 415,
      response_too_large: 413,
      upstream_timeout: 504,
      upstream_access_denied: 403,
      upstream_http_error: 502,
      upstream_request: 502,
    };
    return jsonResponse(
      {
        ok: false,
        stage: fetched.stage,
        error: {
          code: fetched.code,
          message: fetched.message,
          detail: fetched.detail,
          upstreamStatus: fetched.upstreamStatus,
        },
        meta: {
          runtime: runtimeLabel,
          durationMs: Date.now() - startedAt,
          timestamp: new Date().toISOString(),
        },
      },
      statusMap[fetched.stage] || 502,
    );
  }

  const embedInfo = evaluateEmbeddability(
    fetched.xFrameOptions,
    fetched.cspFrameAncestors,
  );
  const meta = extractTitleAndMeta(fetched.html);
  const searchForms = extractSearchForms(fetched.html, fetched.finalUrl);
  const { blocks, totalChars } = extractReadableBlocks(fetched.html);
  const { links, paginationLinks } = extractLinksAndPagination(
    fetched.html,
    fetched.finalUrl,
  );

  return jsonResponse({
    ok: true,
    page: {
      url: fetched.finalUrl,
      hostname: fetched.hostname,
      title: meta.title,
      author: meta.author,
      description: meta.description,
      canEmbedIframe: embedInfo.canEmbedIframe,
      embedBlockedReason: embedInfo.embedBlockedReason,
      searchForms,
      blocks,
      totalChars,
      links,
      paginationLinks,
    },
    meta: {
      runtime: runtimeLabel,
      upstreamStatus: fetched.upstreamStatus,
      responseBytes: fetched.responseBytes,
      upstreamDurationMs: fetched.durationMs,
      totalDurationMs: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
    },
  });
}
