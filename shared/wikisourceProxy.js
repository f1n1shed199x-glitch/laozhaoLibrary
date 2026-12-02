/**
 * Shared Chinese Wikisource MediaWiki API proxy core.
 *
 * Uses strictly Web Standard APIs (fetch, URL, URLSearchParams, Response,
 * AbortController, TextDecoder) so the exact same implementation executes in:
 *   1. Cloudflare Pages Functions (production / wrangler pages dev)
 *   2. Local Express + Vite dev server (preview & verification)
 */

const WIKISOURCE_ORIGIN = 'https://zh.wikisource.org';
const WIKISOURCE_API_URL = `${WIKISOURCE_ORIGIN}/w/api.php`;
const WIKISOURCE_WIKI_BASE = `${WIKISOURCE_ORIGIN}/wiki/`;

const USER_AGENT =
  'PersonalDigitalLibrary/1.0 (+https://zh.wikisource.org; CloudflarePagesFunctions)';

const UPSTREAM_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap
const MAX_SEARCH_QUERY_LENGTH = 120;
const MAX_TITLE_LENGTH = 256;
const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 20;
const MAX_SEARCH_OFFSET = 500;
const MAX_TEXT_BLOCKS = 800;

// MediaWiki disallowed page title characters plus ASCII control chars
const INVALID_TITLE_PATTERN = /[\u0000-\u001F\u007F<>[\]{}|#]/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/g;

/**
 * Create a standardized JSON Response with safe headers.
 */
export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * Create a standardized structured error JSON Response with stage metadata.
 */
function errorResponse({
  status,
  stage,
  code,
  message,
  detail = null,
  upstreamStatus = null,
  durationMs = 0,
}) {
  return jsonResponse(
    {
      ok: false,
      stage,
      error: {
        code,
        message,
        detail,
        upstreamStatus,
      },
      meta: {
        durationMs,
        timestamp: new Date().toISOString(),
        upstream: WIKISOURCE_API_URL,
      },
    },
    status,
  );
}

/**
 * Build a safe Chinese Wikisource article URL from a validated title.
 */
function buildWikisourceUrl(title) {
  const normalized = String(title || '').replace(/ /g, '_');
  return `${WIKISOURCE_WIKI_BASE}${encodeURIComponent(normalized)}`;
}

/**
 * Decode common HTML entities (named & numeric) into plain text.
 */
function decodeHtmlEntities(input) {
  if (!input) return '';
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ensp: ' ',
    emsp: '　',
    mdash: '—',
    ndash: '–',
    hellip: '…',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    middot: '·',
    bull: '•',
  };

  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return '';
        }
      }
      return '';
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return '';
        }
      }
      return '';
    }
    return Object.prototype.hasOwnProperty.call(named, entity)
      ? named[entity]
      : match;
  });
}

/**
 * Strip all HTML tags from a string and decode entities to plain text.
 */
function stripTags(html) {
  if (!html) return '';
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ''));
}

/**
 * Parse MediaWiki search snippet into safe highlighted text tokens.
 * MediaWiki wraps matched terms in <span class="searchmatch">...</span>.
 */
function parseSnippetTokens(snippetHtml) {
  if (!snippetHtml || typeof snippetHtml !== 'string') {
    return { plain: '', tokens: [] };
  }

  const tokens = [];
  const pattern = /<span\s+class="searchmatch">([\s\S]*?)<\/span>/gi;
  let lastIndex = 0;
  let match;

  while ((match = pattern.exec(snippetHtml)) !== null) {
    if (match.index > lastIndex) {
      const before = stripTags(snippetHtml.slice(lastIndex, match.index));
      if (before) {
        tokens.push({ text: before, match: false });
      }
    }
    const matchedText = stripTags(match[1]);
    if (matchedText) {
      tokens.push({ text: matchedText, match: true });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < snippetHtml.length) {
    const tail = stripTags(snippetHtml.slice(lastIndex));
    if (tail) {
      tokens.push({ text: tail, match: false });
    }
  }

  const plain = tokens.map((t) => t.text).join('').replace(/\s+/g, ' ').trim();
  return { plain, tokens };
}

/**
 * Remove balanced HTML elements matching a predicate on opening tags
 * (e.g. headerContainer, noprint, ws-noexport, script, style) safely without
 * catastrophic regex backtracking.
 */
function removeElementsByTagAndMatcher(html, tagName, openTagPredicate) {
  const lowerTag = tagName.toLowerCase();
  const openToken = `<${lowerTag}`;
  const closeToken = `</${lowerTag}`;
  const lowerHtml = html.toLowerCase();

  let cursor = 0;
  let output = '';

  while (cursor < html.length) {
    const startIdx = lowerHtml.indexOf(openToken, cursor);
    if (startIdx === -1) {
      output += html.slice(cursor);
      break;
    }

    // Ensure tag name boundary (e.g. <div followed by whitespace, >, or /)
    const nextChar = lowerHtml[startIdx + openToken.length];
    if (nextChar && !/[\s>/]/.test(nextChar)) {
      output += html.slice(cursor, startIdx + openToken.length);
      cursor = startIdx + openToken.length;
      continue;
    }

    const openEnd = html.indexOf('>', startIdx);
    if (openEnd === -1) {
      output += html.slice(cursor);
      break;
    }

    const openTagStr = html.slice(startIdx, openEnd + 1);
    const shouldStrip = openTagPredicate ? openTagPredicate(openTagStr) : true;

    if (!shouldStrip) {
      output += html.slice(cursor, openEnd + 1);
      cursor = openEnd + 1;
      continue;
    }

    output += html.slice(cursor, startIdx);

    // Self-closing tag
    if (openTagStr.endsWith('/>')) {
      cursor = openEnd + 1;
      continue;
    }

    // Walk balanced nested open/close tags of the same tagName
    let depth = 1;
    let scan = openEnd + 1;
    while (depth > 0 && scan < html.length) {
      const nextOpen = lowerHtml.indexOf(openToken, scan);
      const nextClose = lowerHtml.indexOf(closeToken, scan);

      if (nextClose === -1) {
        scan = html.length;
        break;
      }

      if (nextOpen !== -1 && nextOpen < nextClose) {
        const boundary = lowerHtml[nextOpen + openToken.length];
        const nestedEnd = html.indexOf('>', nextOpen);
        if (nestedEnd === -1) {
          scan = html.length;
          break;
        }
        if (!boundary || /[\s>/]/.test(boundary)) {
          const nestedTag = html.slice(nextOpen, nestedEnd + 1);
          if (!nestedTag.endsWith('/>')) {
            depth += 1;
          }
        }
        scan = nestedEnd + 1;
      } else {
        const closeEnd = html.indexOf('>', nextClose);
        if (closeEnd === -1) {
          scan = html.length;
          break;
        }
        depth -= 1;
        scan = closeEnd + 1;
      }
    }

    cursor = scan;
  }

  return output;
}

/**
 * Convert parsed MediaWiki HTML into clean, safe, structured text blocks
 * suitable for direct React text-node rendering (zero innerHTML / XSS).
 */
function extractContentBlocks(rawHtml) {
  if (!rawHtml || typeof rawHtml !== 'string') {
    return { blocks: [], plainText: '', charCount: 0, truncated: false };
  }

  let cleaned = rawHtml;

  // Strip executable/style tags and HTML comments
  cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, '');
  cleaned = removeElementsByTagAndMatcher(cleaned, 'script');
  cleaned = removeElementsByTagAndMatcher(cleaned, 'style');
  cleaned = removeElementsByTagAndMatcher(cleaned, 'noscript');

  // Strip Wikisource non-content UI chrome (headers, navboxes, sister links, print-hidden)
  const chromePattern =
    /\b(headerContainer|plainSister|ws-noexport|noprint|mw-editsection|toc|navbox|licenseContainer|footertemplate|catlinks)\b/i;
  cleaned = removeElementsByTagAndMatcher(cleaned, 'div', (tag) =>
    chromePattern.test(tag),
  );
  cleaned = removeElementsByTagAndMatcher(cleaned, 'table', (tag) =>
    /headerContainer|navbox|noprint|ws-noexport|metadata|infobox/i.test(tag),
  );
  cleaned = removeElementsByTagAndMatcher(cleaned, 'ul', (tag) =>
    /plainSister|noprint/i.test(tag),
  );
  cleaned = removeElementsByTagAndMatcher(cleaned, 'sup', (tag) =>
    /reference/i.test(tag),
  );

  // Preserve intentional line breaks inside paragraphs/poems
  cleaned = cleaned.replace(/<br\s*\/?>/gi, '\n');

  // Extract ordered structural blocks: headings, paragraphs, blockquotes, list items, table rows
  const blockPattern =
    /<(h[1-6]|p|blockquote|li|dd|dt|pre)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const blocks = [];
  let match;
  let truncated = false;

  while ((match = blockPattern.exec(cleaned)) !== null) {
    const tag = match[1].toLowerCase();
    const innerText = stripTags(match[2])
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (!innerText) continue;

    // Skip single-character navigation symbols left over from MediaWiki chrome
    if (innerText === '▲' || innerText === '↑' || innerText === '编辑') {
      continue;
    }

    if (blocks.length >= MAX_TEXT_BLOCKS) {
      truncated = true;
      break;
    }

    if (tag.startsWith('h')) {
      blocks.push({
        type: 'heading',
        level: Number.parseInt(tag.slice(1), 10) || 2,
        text: innerText.replace(/\s+/g, ' '),
      });
    } else if (tag === 'blockquote') {
      blocks.push({ type: 'quote', text: innerText });
    } else if (tag === 'li') {
      blocks.push({ type: 'list-item', text: innerText });
    } else if (tag === 'pre') {
      blocks.push({ type: 'verse', text: innerText });
    } else {
      blocks.push({ type: 'paragraph', text: innerText });
    }
  }

  // Fallback: if a short page or table-based index has text outside <p>/<li> tags
  if (blocks.length === 0) {
    const fallbackLines = stripTags(
      cleaned.replace(/<\/(div|tr|td|th|section)>/gi, '\n'),
    )
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line.length > 0);

    for (const line of fallbackLines) {
      if (blocks.length >= MAX_TEXT_BLOCKS) {
        truncated = true;
        break;
      }
      blocks.push({ type: 'paragraph', text: line });
    }
  }

  const plainText = blocks.map((b) => b.text).join('\n\n');
  const charCount = plainText.replace(/\s/g, '').length;

  return { blocks, plainText, charCount, truncated };
}

/**
 * Fetch from fixed Chinese Wikisource API with strict timeout, size cap,
 * and origin verification.
 */
async function fetchWikisourceApi(params) {
  const startedAt = Date.now();
  const url = new URL(WIKISOURCE_API_URL);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }

  // Double-check host lock before sending outbound request
  if (url.origin !== WIKISOURCE_ORIGIN || url.pathname !== '/w/api.php') {
    return {
      ok: false,
      stage: 'parameter_validation',
      status: 400,
      code: 'INVALID_UPSTREAM_TARGET',
      message: '请求目标未通过固定上游域名校验。',
      durationMs: Date.now() - startedAt,
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstreamRes = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
    });

    // Verify final URL after any upstream redirect stays strictly on zh.wikisource.org
    if (upstreamRes.url && !upstreamRes.url.startsWith(`${WIKISOURCE_ORIGIN}/`)) {
      return {
        ok: false,
        stage: 'upstream_request',
        status: 502,
        code: 'UPSTREAM_REDIRECT_REJECTED',
        message: '上游接口发生了非预期域名跳转，已拒绝响应。',
        upstreamStatus: upstreamRes.status,
        durationMs: Date.now() - startedAt,
      };
    }

    if (upstreamRes.status === 429) {
      return {
        ok: false,
        stage: 'upstream_request',
        status: 429,
        code: 'UPSTREAM_RATE_LIMITED',
        message: '中文维基文库 API 触发频率限制，请稍后再试。',
        detail: `HTTP 429 (${upstreamRes.statusText || 'Too Many Requests'})`,
        upstreamStatus: 429,
        durationMs: Date.now() - startedAt,
      };
    }

    if (!upstreamRes.ok) {
      return {
        ok: false,
        stage: 'upstream_request',
        status: 502,
        code: 'UPSTREAM_HTTP_ERROR',
        message: `中文维基文库 API 返回异常状态码 (${upstreamRes.status})。`,
        detail: `HTTP ${upstreamRes.status} ${upstreamRes.statusText || ''}`.trim(),
        upstreamStatus: upstreamRes.status,
        durationMs: Date.now() - startedAt,
      };
    }

    // Check Content-Length header early if present
    const declaredLength = Number(upstreamRes.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
      return {
        ok: false,
        stage: 'response_parse',
        status: 502,
        code: 'RESPONSE_TOO_LARGE',
        message: '上游返回内容超过单次安全大小限制（2 MB）。',
        detail: `Content-Length: ${declaredLength} bytes`,
        upstreamStatus: upstreamRes.status,
        durationMs: Date.now() - startedAt,
      };
    }

    // Stream-read body with strict byte cap
    const textBody = await readTextWithLimit(upstreamRes, MAX_RESPONSE_BYTES);
    if (textBody.exceeded) {
      return {
        ok: false,
        stage: 'response_parse',
        status: 502,
        code: 'RESPONSE_TOO_LARGE',
        message: '上游返回数据流超过安全大小限制（2 MB）。',
        detail: `Exceeded ${MAX_RESPONSE_BYTES} bytes`,
        upstreamStatus: upstreamRes.status,
        durationMs: Date.now() - startedAt,
      };
    }

    let data;
    try {
      data = JSON.parse(textBody.text);
    } catch (parseErr) {
      return {
        ok: false,
        stage: 'response_parse',
        status: 502,
        code: 'INVALID_UPSTREAM_JSON',
        message: '无法解析维基文库返回的 JSON 数据。',
        detail: parseErr instanceof Error ? parseErr.message : String(parseErr),
        upstreamStatus: upstreamRes.status,
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      ok: true,
      data,
      upstreamStatus: upstreamRes.status,
      durationMs: Date.now() - startedAt,
      bytes: textBody.bytes,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const isAbort =
      err &&
      typeof err === 'object' &&
      ('name' in err ? err.name === 'AbortError' : false);

    if (isAbort) {
      return {
        ok: false,
        stage: 'upstream_request',
        status: 504,
        code: 'UPSTREAM_TIMEOUT',
        message: `请求中文维基文库超时（超过 ${UPSTREAM_TIMEOUT_MS / 1000} 秒未响应）。`,
        detail: `Timeout after ${durationMs}ms`,
        durationMs,
      };
    }

    return {
      ok: false,
      stage: 'upstream_request',
      status: 502,
      code: 'UPSTREAM_NETWORK_ERROR',
      message: 'Pages Functions 无法连接到中文维基文库服务器。',
      detail: err instanceof Error ? err.message : String(err),
      durationMs,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Read a Fetch Response body as UTF-8 text while enforcing a maximum byte cap.
 */
async function readTextWithLimit(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    const bytes = new TextEncoder().encode(text).byteLength;
    return { exceeded: bytes > maxBytes, text, bytes };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let totalBytes = 0;
  let text = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        return { exceeded: true, text: '', bytes: totalBytes };
      }

      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { exceeded: false, text, bytes: totalBytes };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore lock errors
    }
  }
}

/**
 * Handler for GET /api/health
 */
export async function handleHealthRequest(request, runtimeLabel = 'cloudflare-pages-functions') {
  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'request_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: '仅支持 GET 请求。',
    });
  }

  return jsonResponse({
    ok: true,
    service: 'personal-digital-library-api',
    runtime: runtimeLabel,
    upstreamTarget: WIKISOURCE_API_URL,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Handler for GET /api/wikisource/search
 * Query params:
 *   - q: search keyword (required, 1..120 chars)
 *   - limit: results per page (optional, 1..20, default 10)
 *   - offset: pagination offset (optional, 0..500, default 0)
 */
export async function handleWikisourceSearch(request, runtimeLabel = 'cloudflare-pages-functions') {
  const startedAt = Date.now();

  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: '搜索接口仅支持 GET 请求。',
      durationMs: Date.now() - startedAt,
    });
  }

  const url = new URL(request.url);
  const rawQuery = url.searchParams.get('q') ?? '';
  const query = rawQuery.replace(CONTROL_CHAR_PATTERN, '').trim();

  if (!query) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'MISSING_QUERY',
      message: '请输入搜索关键词（参数 q 不能为空）。',
      durationMs: Date.now() - startedAt,
    });
  }

  if (query.length > MAX_SEARCH_QUERY_LENGTH) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'QUERY_TOO_LONG',
      message: `搜索关键词过长，最多支持 ${MAX_SEARCH_QUERY_LENGTH} 个字符。`,
      durationMs: Date.now() - startedAt,
    });
  }

  const rawLimit = url.searchParams.get('limit');
  let limit = DEFAULT_SEARCH_LIMIT;
  if (rawLimit !== null && rawLimit !== '') {
    const parsedLimit = Number.parseInt(rawLimit, 10);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
      return errorResponse({
        status: 400,
        stage: 'parameter_validation',
        code: 'INVALID_LIMIT',
        message: '参数 limit 必须为正整数。',
        durationMs: Date.now() - startedAt,
      });
    }
    limit = Math.min(parsedLimit, MAX_SEARCH_LIMIT);
  }

  const rawOffset = url.searchParams.get('offset');
  let offset = 0;
  if (rawOffset !== null && rawOffset !== '') {
    const parsedOffset = Number.parseInt(rawOffset, 10);
    if (!Number.isFinite(parsedOffset) || parsedOffset < 0) {
      return errorResponse({
        status: 400,
        stage: 'parameter_validation',
        code: 'INVALID_OFFSET',
        message: '参数 offset 必须为非负整数。',
        durationMs: Date.now() - startedAt,
      });
    }
    offset = Math.min(parsedOffset, MAX_SEARCH_OFFSET);
  }

  const upstream = await fetchWikisourceApi({
    action: 'query',
    list: 'search',
    srsearch: query,
    srnamespace: 0,
    srlimit: limit,
    sroffset: offset,
    srprop: 'snippet|size|wordcount|timestamp|titlesnippet',
    format: 'json',
    formatversion: 2,
    utf8: 1,
  });

  if (!upstream.ok) {
    return errorResponse({
      status: upstream.status,
      stage: upstream.stage,
      code: upstream.code,
      message: upstream.message,
      detail: upstream.detail,
      upstreamStatus: upstream.upstreamStatus,
      durationMs: upstream.durationMs,
    });
  }

  if (upstream.data?.error) {
    return errorResponse({
      status: 502,
      stage: 'upstream_api_error',
      code: upstream.data.error.code || 'MEDIAWIKI_API_ERROR',
      message: '维基文库搜索接口返回错误。',
      detail: upstream.data.error.info || JSON.stringify(upstream.data.error),
      upstreamStatus: upstream.upstreamStatus,
      durationMs: upstream.durationMs,
    });
  }

  const searchList = Array.isArray(upstream.data?.query?.search)
    ? upstream.data.query.search
    : [];
  const totalHits = Number(upstream.data?.query?.searchinfo?.totalhits ?? searchList.length);
  const nextOffset =
    typeof upstream.data?.continue?.sroffset === 'number'
      ? upstream.data.continue.sroffset
      : null;

  const results = searchList.map((item) => {
    const title = String(item.title || '');
    const snippetParsed = parseSnippetTokens(item.snippet || '');
    return {
      pageId: Number(item.pageid || 0),
      title,
      bookTitle: title.includes('/') ? title.split('/')[0] : title,
      isSubpage: title.includes('/'),
      snippet: snippetParsed.plain,
      snippetTokens: snippetParsed.tokens,
      wordCount: Number(item.wordcount || 0),
      sizeBytes: Number(item.size || 0),
      updatedAt: item.timestamp ? String(item.timestamp) : null,
      sourceUrl: buildWikisourceUrl(title),
    };
  });

  return jsonResponse({
    ok: true,
    query,
    pagination: {
      limit,
      offset,
      totalHits,
      hasMore: nextOffset !== null && nextOffset <= MAX_SEARCH_OFFSET,
      nextOffset:
        nextOffset !== null && nextOffset <= MAX_SEARCH_OFFSET ? nextOffset : null,
    },
    results,
    meta: {
      runtime: runtimeLabel,
      upstream: WIKISOURCE_API_URL,
      upstreamStatus: upstream.upstreamStatus,
      durationMs: Date.now() - startedAt,
      upstreamDurationMs: upstream.durationMs,
      responseBytes: upstream.bytes,
      timestamp: new Date().toISOString(),
    },
  });
}

/**
 * Handler for GET /api/wikisource/page
 * Query params:
 *   - title: Wikisource page title (required, 1..256 chars)
 */
export async function handleWikisourcePage(request, runtimeLabel = 'cloudflare-pages-functions') {
  const startedAt = Date.now();

  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: '正文接口仅支持 GET 请求。',
      durationMs: Date.now() - startedAt,
    });
  }

  const url = new URL(request.url);
  const rawTitle = url.searchParams.get('title') ?? '';
  const title = rawTitle.trim();

  if (!title) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'MISSING_TITLE',
      message: '缺少页面标题参数（title 不能为空）。',
      durationMs: Date.now() - startedAt,
    });
  }

  if (title.length > MAX_TITLE_LENGTH) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'TITLE_TOO_LONG',
      message: `页面标题过长，最多支持 ${MAX_TITLE_LENGTH} 个字符。`,
      durationMs: Date.now() - startedAt,
    });
  }

  if (INVALID_TITLE_PATTERN.test(title)) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'INVALID_TITLE',
      message: '页面标题包含非法字符。',
      durationMs: Date.now() - startedAt,
    });
  }

  const upstream = await fetchWikisourceApi({
    action: 'parse',
    page: title,
    prop: 'text|tocdata|displaytitle|revid|links',
    redirects: 1,
    disableeditsection: 1,
    disablelimitreport: 1,
    format: 'json',
    formatversion: 2,
    utf8: 1,
  });

  if (!upstream.ok) {
    return errorResponse({
      status: upstream.status,
      stage: upstream.stage,
      code: upstream.code,
      message: upstream.message,
      detail: upstream.detail,
      upstreamStatus: upstream.upstreamStatus,
      durationMs: upstream.durationMs,
    });
  }

  if (upstream.data?.error) {
    const mwCode = upstream.data.error.code || 'MEDIAWIKI_API_ERROR';
    const isNotFound = mwCode === 'missingtitle' || mwCode === 'nosuchpageid';
    return errorResponse({
      status: isNotFound ? 404 : 502,
      stage: 'upstream_api_error',
      code: mwCode,
      message: isNotFound
        ? `在中文维基文库中未找到页面「${title}」。`
        : '维基文库正文解析接口返回错误。',
      detail: upstream.data.error.info || JSON.stringify(upstream.data.error),
      upstreamStatus: upstream.upstreamStatus,
      durationMs: upstream.durationMs,
    });
  }

  const parsed = upstream.data?.parse;
  if (!parsed || typeof parsed.text !== 'string') {
    return errorResponse({
      status: 502,
      stage: 'response_parse',
      code: 'EMPTY_PARSE_RESULT',
      message: '维基文库未返回有效的页面解析结果。',
      upstreamStatus: upstream.upstreamStatus,
      durationMs: upstream.durationMs,
    });
  }

  const resolvedTitle = String(parsed.title || title);
  const displayTitle = stripTags(parsed.displaytitle || resolvedTitle).trim() || resolvedTitle;
  const extracted = extractContentBlocks(parsed.text);

  // Extract TOC sections from tocdata.sections
  const rawSections = Array.isArray(parsed.tocdata?.sections)
    ? parsed.tocdata.sections
    : [];
  const sections = rawSections
    .map((sec) => ({
      index: String(sec.number || sec.index || ''),
      level: Number(sec.toclevel || 1),
      title: stripTags(String(sec.line || '')).trim(),
      anchor: String(sec.anchor || ''),
    }))
    .filter((sec) => sec.title.length > 0);

  // Extract existing child subpages (e.g. 紅樓夢/第001回) from parsed links
  const prefix = `${resolvedTitle}/`;
  const rawLinks = Array.isArray(parsed.links) ? parsed.links : [];
  const seenSubpages = new Set();
  const subpages = [];

  for (const link of rawLinks) {
    const linkTitle = typeof link?.title === 'string' ? link.title : '';
    if (
      link?.ns === 0 &&
      link?.exists === true &&
      linkTitle.startsWith(prefix) &&
      !seenSubpages.has(linkTitle)
    ) {
      seenSubpages.add(linkTitle);
      subpages.push({
        title: linkTitle,
        label: linkTitle.slice(prefix.length),
        sourceUrl: buildWikisourceUrl(linkTitle),
      });
    }
    if (subpages.length >= 200) break;
  }

  const isEmpty = extracted.blocks.length === 0 && subpages.length === 0;

  return jsonResponse({
    ok: true,
    page: {
      pageId: Number(parsed.pageid || 0),
      revId: Number(parsed.revid || 0),
      requestedTitle: title,
      title: resolvedTitle,
      displayTitle,
      sourceUrl: buildWikisourceUrl(resolvedTitle),
      redirects: Array.isArray(parsed.redirects)
        ? parsed.redirects.map((r) => ({
            from: String(r.from || ''),
            to: String(r.to || ''),
          }))
        : [],
      isEmpty,
      charCount: extracted.charCount,
      blockCount: extracted.blocks.length,
      truncated: extracted.truncated,
      blocks: extracted.blocks,
      sections,
      subpages,
    },
    meta: {
      runtime: runtimeLabel,
      upstream: WIKISOURCE_API_URL,
      upstreamStatus: upstream.upstreamStatus,
      durationMs: Date.now() - startedAt,
      upstreamDurationMs: upstream.durationMs,
      responseBytes: upstream.bytes,
      timestamp: new Date().toISOString(),
    },
  });
}
