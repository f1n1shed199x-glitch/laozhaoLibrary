/**
 * Shared National Library of China (中国国家图书馆) public catalog proxy module.
 * Compatible with Cloudflare Pages Functions (Web Standard APIs only — zero Node.js built-ins)
 * and local Node dev server via server.ts.
 *
 * Security & Compliance guarantees:
 * - Strictly restricted to verified official `read.nlc.cn` public catalog endpoints.
 * - Never accepts arbitrary URLs (prevents SSRF / open proxy abuse).
 * - Never forwards user cookies/credentials and never bypasses login, borrow limits, or DRM.
 * - Enforces request timeout (12s) and response size limit (2 MB).
 * - Strips all HTML tags/scripts server-side and returns plain-text structured catalog metadata.
 */

const NLC_READ_ORIGIN = 'http://read.nlc.cn';
const ALLOWED_UPSTREAM_HOSTS = new Set(['read.nlc.cn']);
const UPSTREAM_TIMEOUT_MS = 12000;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024; // 2 MB cap
const USER_AGENT =
  'PersonalDigitalLibrary/1.0 (CloudflarePagesFunctions; PublicCatalogClient)';

/**
 * Verified public channels on National Library of China Reader Cloud Portal (read.nlc.cn).
 */
export const NLC_CHANNELS = {
  guji: {
    id: 'guji',
    searchType: '10024',
    showType: '1',
    label: '中华古籍资源库',
    shortLabel: '数字古籍',
    defaultAccessType: 'online_only',
    defaultAccessLabel: '官方免费在线阅览',
    defaultAccessNote:
      '国家图书馆「中华古籍资源库」公开数字化影像，支持官方页面免费在线阅览；本站仅提供书目检索与官方跳转，不支持批量下载。',
    description: '善本与数字古籍影像书目，包含版本项、善本书号、四部分类及藏本附注',
  },
  ebooks: {
    id: 'ebooks',
    searchType: '1',
    showType: '1',
    label: '中文电子图书',
    shortLabel: '电子图书',
    defaultAccessType: 'auth_required',
    defaultAccessLabel: '需馆内/授权访问',
    defaultAccessNote:
      '受图书版权限制，国家图书馆公开页面仅开放书目元数据检索，正文仅限国家图书馆馆内资源服务用机或授权访问。',
    description: '现当代中文图书书目，包含作者、出版社、出版日期、ISBN 及摘要',
  },
  minguo: {
    id: 'minguo',
    searchType: '24',
    showType: '1',
    label: '民国图书',
    shortLabel: '民国图书',
    defaultAccessType: 'online_only',
    defaultAccessLabel: '官方在线阅览 / 馆藏书目',
    defaultAccessNote:
      '民国时期文献书目，包含馆藏索书号、中图分类、出版者与载体形态，部分数字化文献支持国家图书馆官方页面在线阅览。',
    description: '民国时期公开书目与馆藏索书号（MG 索书号体系）',
  },
  rare_union: {
    id: 'rare_union',
    searchType: '62',
    showType: '3',
    label: '中华古籍善本联合书目',
    shortLabel: '善本联合书目',
    defaultAccessType: 'online_only',
    defaultAccessLabel: '联合书目与书影在线阅览',
    defaultAccessNote:
      '海内外多家图书馆联合古籍善本书目，包含收藏单位、典藏号与书影大图在线查看链接。',
    description: '海内外联合馆藏善本书目、典藏号与收藏单位信息',
  },
  guji_common: {
    id: 'guji_common',
    searchType: '10026',
    showType: '1',
    label: '普通古籍',
    shortLabel: '普通古籍',
    defaultAccessType: 'online_only',
    defaultAccessLabel: '官方免费在线阅览',
    defaultAccessNote:
      '国家图书馆普通古籍数字化书目与影像，支持跳转官方页面在线阅览。',
    description: '国家图书馆普通古籍藏本、刻本版本与丛编信息',
  },
};

const SEARCH_TYPE_TO_CHANNEL = Object.fromEntries(
  Object.values(NLC_CHANNELS).map((ch) => [ch.searchType, ch]),
);

const VALID_INDEX_NAME_RE = /^[a-zA-Z0-9_]{1,40}$/;
const VALID_FID_RE = /^[a-zA-Z0-9._-]{1,96}$/;
const VALID_SHOW_TYPES = new Set(['1', '2', '3']);

export function buildOfficialNlcPortals(query = '') {
  const q = String(query || '').trim();
  const encoded = encodeURIComponent(q);
  return [
    {
      id: 'nlc-opac',
      name: '国家图书馆 OPAC 馆藏目录',
      url: 'http://opac.nlc.cn/F/?func=file&file_name=login-session',
      accessType: 'auth_required',
      note: '完整中外文馆藏书目、ISBN 与实体借阅状态查询（跨境直连较慢，建议浏览器直接打开）。',
    },
    {
      id: 'nlc-read-guji',
      name: '中华古籍资源库（读者云门户）',
      url: q
        ? `http://read.nlc.cn/allSearch/searchList?searchType=10024&showType=1&pageNo=1&searchWord=${encoded}`
        : 'http://read.nlc.cn/thematDataSearch/toGujiIndex',
      accessType: 'online_only',
      note: '公开数字化古籍影像，官方页面支持免费在线阅览。',
    },
    {
      id: 'nlc-read-ebooks',
      name: '读者云门户 · 中文电子图书',
      url: q
        ? `http://read.nlc.cn/allSearch/searchList?searchType=1&showType=1&pageNo=1&searchWord=${encoded}`
        : 'http://read.nlc.cn/allSearch/searchList?searchType=1&showType=1&pageNo=1',
      accessType: 'auth_required',
      note: '公开检索电子书书目；全文受版权保护需馆内用机或授权访问。',
    },
    {
      id: 'nlc-guji-smart',
      name: '中华古籍智慧化服务平台',
      url: 'https://guji.nlc.cn/',
      accessType: 'online_only',
      note: '国家图书馆新版古籍阅览与全文检索官方入口。',
    },
    {
      id: 'nlc-wenjin',
      name: '国家图书馆 · 文津搜索',
      url: 'http://find.nlc.cn/',
      accessType: 'auth_required',
      note: '一站式跨库学术与馆藏发现平台，部分外购数据库需读者证登录。',
    },
  ];
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function errorResponse({
  status,
  stage,
  code,
  message,
  detail = null,
  upstreamStatus = null,
  durationMs = 0,
  runtime = 'unknown',
  query = '',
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
      officialPortals: buildOfficialNlcPortals(query),
      meta: {
        durationMs,
        runtime,
        timestamp: new Date().toISOString(),
      },
    },
    status,
  );
}

function decodeHtmlEntities(input) {
  if (!input) return '';
  return String(input)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    });
}

function stripTagsToText(html) {
  if (!html) return '';
  return decodeHtmlEntities(
    String(html)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      // Remove inline highlight spans without inserting spaces inside CJK words
      .replace(/<\/?(?:span|font|em|strong|b|i|u|mark)\b[^>]*>/gi, '')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/###@@@/g, ' / ')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBalancedSpanByClass(html, className) {
  const openRe = new RegExp(
    `<span\\b[^>]*class=["'][^"']*\\b${className}\\b[^"']*["'][^>]*>`,
    'i',
  );
  const openMatch = openRe.exec(html);
  if (!openMatch) return null;

  const contentStart = openMatch.index + openMatch[0].length;
  const tagRe = /<(\/?)span\b[^>]*>/gi;
  tagRe.lastIndex = contentStart;
  let depth = 1;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[1] === '/') {
      depth -= 1;
      if (depth === 0) {
        return html.slice(contentStart, m.index);
      }
    } else {
      depth += 1;
    }
  }
  return html.slice(contentStart);
}

function cleanFieldValue(value) {
  const cleaned = stripTagsToText(value).replace(/^[:：\s]+/, '').trim();
  if (!cleaned || cleaned === '无' || cleaned === 'null' || cleaned === 'undefined') {
    return null;
  }
  return cleaned;
}

function splitAuthors(raw) {
  const cleaned = cleanFieldValue(raw);
  if (!cleaned) return [];
  return cleaned
    .split(/[；;]\s*|\s{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitSubjects(raw) {
  const cleaned = cleanFieldValue(raw);
  if (!cleaned) return [];
  return cleaned
    .split(/\s*\/\s*|\s+|[；;、,，]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 40);
}

function normalizeRelativeNlcUrl(rawHref) {
  if (!rawHref) return null;
  const decoded = decodeHtmlEntities(String(rawHref).trim());
  if (!decoded || decoded.startsWith('#') || decoded.toLowerCase().startsWith('javascript:')) {
    return null;
  }
  try {
    const resolved = new URL(decoded, NLC_READ_ORIGIN);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    const host = resolved.hostname.toLowerCase();
    if (host !== 'read.nlc.cn' && !host.endsWith('.nlc.cn')) {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

async function fetchNlcHtml(targetUrl) {
  const startedAt = Date.now();
  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    return {
      ok: false,
      stage: 'parameter_validation',
      code: 'INVALID_UPSTREAM_URL',
      message: '构造的国家图书馆上游地址无效。',
      detail: null,
      upstreamStatus: null,
      durationMs: Date.now() - startedAt,
    };
  }

  if (!ALLOWED_UPSTREAM_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
    return {
      ok: false,
      stage: 'parameter_validation',
      code: 'DISALLOWED_UPSTREAM_HOST',
      message: '禁止访问非国家图书馆白名单域名。',
      detail: parsedUrl.hostname,
      upstreamStatus: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    let currentUrl = parsedUrl.toString();
    let res = null;

    // Follow at most 2 safe redirects within allowed NLC host only
    for (let hops = 0; hops < 3; hops += 1) {
      res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'accept-language': 'zh-CN,zh;q=0.9',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) break;
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.hostname.toLowerCase().includes('sso')) {
          return {
            ok: false,
            stage: 'upstream_access_denied',
            code: 'NLC_LOGIN_REQUIRED',
            message: '国家图书馆该页面跳转至统一身份认证（需要登录），本站不绕过登录限制。',
            detail: `Redirected to ${nextUrl.hostname}`,
            upstreamStatus: res.status,
            durationMs: Date.now() - startedAt,
          };
        }
        if (!ALLOWED_UPSTREAM_HOSTS.has(nextUrl.hostname.toLowerCase())) {
          return {
            ok: false,
            stage: 'upstream_request',
            code: 'UNEXPECTED_REDIRECT_HOST',
            message: '国家图书馆上游返回了白名单之外的重定向地址，已安全拦截。',
            detail: nextUrl.hostname,
            upstreamStatus: res.status,
            durationMs: Date.now() - startedAt,
          };
        }
        currentUrl = nextUrl.toString();
        continue;
      }
      break;
    }

    if (!res) {
      return {
        ok: false,
        stage: 'upstream_request',
        code: 'UPSTREAM_EMPTY_RESPONSE',
        message: '未收到国家图书馆服务器响应。',
        detail: null,
        upstreamStatus: null,
        durationMs: Date.now() - startedAt,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        stage: 'upstream_access_denied',
        code: 'UPSTREAM_ACCESS_DENIED',
        message: `国家图书馆服务器拒绝公开访问（HTTP ${res.status}），可能需要登录或馆内网络权限。`,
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
        message: `国家图书馆上游返回异常状态码（HTTP ${res.status}）。`,
        detail: `HTTP ${res.status} ${res.statusText || ''}`.trim(),
        upstreamStatus: res.status,
        durationMs: Date.now() - startedAt,
      };
    }

    // Stream-read with strict 2 MB size cap
    const reader = res.body?.getReader();
    let chunks = [];
    let totalBytes = 0;

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_UPSTREAM_BYTES) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          return {
            ok: false,
            stage: 'response_parse',
            code: 'UPSTREAM_RESPONSE_TOO_LARGE',
            message: '国家图书馆响应体积超过 2 MB 安全限制，已中止读取。',
            detail: `Exceeded ${MAX_UPSTREAM_BYTES} bytes`,
            upstreamStatus: res.status,
            durationMs: Date.now() - startedAt,
          };
        }
        chunks.push(value);
      }
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      totalBytes = buf.byteLength;
      if (totalBytes > MAX_UPSTREAM_BYTES) {
        return {
          ok: false,
          stage: 'response_parse',
          code: 'UPSTREAM_RESPONSE_TOO_LARGE',
          message: '国家图书馆响应体积超过 2 MB 安全限制。',
          detail: `${totalBytes} bytes`,
          upstreamStatus: res.status,
          durationMs: Date.now() - startedAt,
        };
      }
      chunks = [buf];
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const html = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    if (html.includes('错误代码：500') || html.includes('系统内部错误')) {
      return {
        ok: false,
        stage: 'upstream_http_error',
        code: 'NLC_INTERNAL_PAGE_ERROR',
        message: '国家图书馆检索页返回系统内部错误（500），请稍后重试或切换检索库。',
        detail: 'Upstream HTML contained 错误代码：500',
        upstreamStatus: 500,
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      ok: true,
      html,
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
        ? `请求国家图书馆公开目录超时（超过 ${UPSTREAM_TIMEOUT_MS / 1000} 秒），可直接通过下方官方入口访问。`
        : '无法连接到国家图书馆服务器（read.nlc.cn），请检查网络或使用下方官方直达入口。',
      detail: err instanceof Error ? err.message : String(err),
      upstreamStatus: null,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function parseSearchListHtml(html, channelConfig, pageNo) {
  // Remove HTML comments first because read.nlc.cn leaves commented duplicate tags
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, '');

  const totalMatch = cleanHtml.match(/var\s+pageTotal\s*=\s*['"](\d+)['"]/i);
  const pageSizeMatch = cleanHtml.match(/var\s+pageSize\s*=\s*['"](\d+)['"]/i);

  const totalHits = totalMatch ? Number.parseInt(totalMatch[1], 10) : 0;
  const pageSize = pageSizeMatch ? Number.parseInt(pageSizeMatch[1], 10) : 12;

  const results = [];
  const seenKeys = new Set();

  const liRegex =
    /<li[^>]*>\s*<a[^>]+href=["'](\/allSearch\/searchDetail\?[^"']+)["'][^>]*>([\s\S]*?)<\/a>\s*<\/li>/gi;
  let match;

  while ((match = liRegex.exec(cleanHtml)) !== null) {
    const rawHref = decodeHtmlEntities(match[1]);
    const innerHtml = match[2];

    const detailUrl = normalizeRelativeNlcUrl(rawHref);
    if (!detailUrl) continue;

    let searchType = channelConfig.searchType;
    let showType = channelConfig.showType;
    let indexName = '';
    let fid = '';

    try {
      const parsedHref = new URL(detailUrl);
      searchType = parsedHref.searchParams.get('searchType') || searchType;
      showType = parsedHref.searchParams.get('showType') || showType;
      indexName = (parsedHref.searchParams.get('indexName') || '').trim();
      fid = (parsedHref.searchParams.get('fid') || '').trim();
    } catch {
      continue;
    }

    if (!indexName || !fid) continue;
    const dedupKey = `${searchType}:${indexName}:${fid}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const titleHtml = extractBalancedSpanByClass(innerHtml, 'tt');
    const title = cleanFieldValue(titleHtml || '') || fid;

    const paragraphs = [...innerHtml.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((p) => stripTagsToText(p[1]))
      .filter(Boolean);

    let authorRaw = null;
    let publisher = null;
    let publicationDate = null;
    let holdings = null;
    const extraMeta = [];

    for (const line of paragraphs) {
      const sepIdx = line.search(/[:：]/);
      if (sepIdx === -1) {
        extraMeta.push(line);
        continue;
      }
      const key = line.slice(0, sepIdx).trim();
      const val = cleanFieldValue(line.slice(sepIdx + 1));
      if (!val) continue;

      if (key.includes('作者') || key.includes('责任者')) {
        authorRaw = authorRaw ? `${authorRaw}；${val}` : val;
      } else if (key.includes('出版社') || key.includes('出版者')) {
        publisher = val;
      } else if (key.includes('出版') || key.includes('时间') || key.includes('年代')) {
        publicationDate = val;
      } else if (key.includes('馆藏') || key.includes('索书') || key.includes('收藏')) {
        holdings = val;
      } else {
        extraMeta.push(`${key}：${val}`);
      }
    }

    const authors = splitAuthors(authorRaw);

    results.push({
      id: dedupKey,
      channel: channelConfig.id,
      channelLabel: channelConfig.label,
      searchType,
      showType,
      indexName,
      fid,
      title,
      authors,
      authorDisplay: authors.length > 0 ? authors.join('；') : null,
      publisher,
      publicationDate,
      isbn: null,
      holdings,
      extraMeta,
      detailUrl,
      accessType: channelConfig.defaultAccessType,
      accessLabel: channelConfig.defaultAccessLabel,
      accessNote: channelConfig.defaultAccessNote,
    });
  }

  const effectiveTotal = Math.max(totalHits, results.length);
  const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(effectiveTotal / pageSize)) : 1;

  return {
    results,
    pagination: {
      page: pageNo,
      pageSize,
      totalHits: effectiveTotal,
      totalPages,
      hasPrev: pageNo > 1,
      hasNext: pageNo < totalPages && results.length > 0,
    },
  };
}

function parseDetailHtml(html, params, channelConfig) {
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, '');

  // Scope extraction strictly to the book detail card so page header divs are never matched
  const bookSectionIdx = cleanHtml.indexOf('SZZY2018_Book');
  const bookScope =
    bookSectionIdx > -1 ? cleanHtml.slice(bookSectionIdx) : cleanHtml;

  const hiddenTitle = bookScope.match(
    /<input[^>]+id=["']title["'][^>]+value=["']([^"']*)["']/i,
  )?.[1];
  const hiddenAuthor = bookScope.match(
    /<input[^>]+id=["']author["'][^>]+value=["']([^"']*)["']/i,
  )?.[1];
  const divTitle = bookScope.match(
    /<div[^>]+class=["']title["'][^>]*>([\s\S]*?)<\/div>/i,
  )?.[1];

  const title =
    cleanFieldValue(hiddenTitle) || cleanFieldValue(divTitle) || params.fid;

  // Extract XiangXi detail metadata block
  const xiangxiMatch = cleanHtml.match(
    /<div[^>]+class=["'][^"']*XiangXi[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<div[^>]+class=["'][^"']*FenXiang/i,
  );
  const xiangxiBlock = xiangxiMatch ? xiangxiMatch[1] : '';

  const rawFields = [];
  const fieldMap = new Map();

  const labelRegex = /<label[^>]*>([\s\S]*?)<\/label>/gi;
  let lMatch;
  while ((lMatch = labelRegex.exec(xiangxiBlock)) !== null) {
    const text = stripTagsToText(lMatch[1]);
    if (!text) continue;
    const sepIdx = text.search(/[:：]/);
    if (sepIdx === -1) continue;
    const key = text.slice(0, sepIdx).trim();
    const val = cleanFieldValue(text.slice(sepIdx + 1));
    if (!key || !val) continue;
    rawFields.push({ label: key, value: val });
    if (!fieldMap.has(key)) {
      fieldMap.set(key, val);
    }
  }

  const pickFirst = (...keys) => {
    for (const k of keys) {
      if (fieldMap.has(k)) return fieldMap.get(k);
    }
    return null;
  };

  const authorRaw =
    pickFirst('作者', '责任者') || cleanFieldValue(hiddenAuthor) || null;
  const authors = splitAuthors(authorRaw);
  const publisher = pickFirst('出版社', '出版者');
  const publicationDate = pickFirst('出版日期', '出版时间', '出版发行项', '时间');
  const publicationPlace = pickFirst('出版地');
  const isbn = pickFirst('ISBN', 'isbn');
  const callNumber = pickFirst('馆藏信息', '善本书号', '典藏號', '典藏号', '著录编号');
  const holdingsNotes = [
    pickFirst('馆藏信息'),
    pickFirst('收藏单位'),
    pickFirst('现有藏本附注'),
    pickFirst('善本书号') ? `善本书号：${pickFirst('善本书号')}` : null,
    pickFirst('典藏號', '典藏号')
      ? `典藏号：${pickFirst('典藏號', '典藏号')}`
      : null,
  ].filter(Boolean);
  const uniqueHoldings = [...new Set(holdingsNotes)];
  const holdings = uniqueHoldings.length > 0 ? uniqueHoldings.join(' · ') : null;

  const classification = pickFirst('中图分类', '四部分类号');
  const edition = [pickFirst('版本项', '版本说明'), pickFirst('版本书目史注')]
    .filter(Boolean)
    .join('；') || null;
  const series = pickFirst('丛编项');
  const physicalDescription = pickFirst('载体形态', '装帧形式');
  const subjects = splitSubjects(pickFirst('主题'));
  const summary = pickFirst('摘要', '提要');
  const pinyinTitle = pickFirst('拼音题名');

  // Detect real reading/access controls from the official page without bypassing restrictions
  const singleBtnsMatch = cleanHtml.match(
    /<div[^>]+id=["']single["'][^>]*>([\s\S]*?)<\/div>/i,
  );
  const singleBtnsHtml = singleBtnsMatch ? singleBtnsMatch[1] : '';

  const directOpenMatch = singleBtnsHtml.match(
    /href=["'](\/OutOpenBook\/(?:OpenObjectBook|OpenObjectPic)\?[^"']+)["']/i,
  );
  const usesRestrictedOpzwts =
    /onclick=["'][^"']*opzwts\(/i.test(singleBtnsHtml) ||
    cleanHtml.includes('仅限我馆资源服务用机阅读');

  const onlineReadUrl =
    !usesRestrictedOpzwts && directOpenMatch
      ? normalizeRelativeNlcUrl(directOpenMatch[1])
      : null;

  // Parse volume list if present (for multi-volume ancient books /民国图书)
  const volumes = [];
  const multipleMatch = cleanHtml.match(
    /<div[^>]+id=["']multiple["'][^>]*>([\s\S]*?)<\/div>\s*(?:<div[^>]+class=["'][^"']*MuLu|<div[^>]+id=["']catalogDiv|<\/div>)/i,
  );
  if (multipleMatch) {
    const volLiRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
    let vMatch;
    while ((vMatch = volLiRegex.exec(multipleMatch[1])) !== null && volumes.length < 40) {
      const liHtml = vMatch[1];
      const volLabel = cleanFieldValue(
        liHtml.match(/<a[^>]+class=["']aa["'][^>]*>([\s\S]*?)<\/a>/i)?.[1],
      );
      const volReadHref = !usesRestrictedOpzwts
        ? liHtml.match(/href=["'](\/OutOpenBook\/[^"']+)["']/i)?.[1]
        : null;
      if (volLabel) {
        volumes.push({
          label: volLabel,
          readUrl: volReadHref ? normalizeRelativeNlcUrl(volReadHref) : null,
        });
      }
    }
  }

  let accessType = channelConfig.defaultAccessType;
  let accessLabel = channelConfig.defaultAccessLabel;
  let accessNote = channelConfig.defaultAccessNote;

  if (usesRestrictedOpzwts) {
    accessType = 'auth_required';
    accessLabel = '需馆内用机 / 授权访问';
    accessNote =
      '国家图书馆官方页面明确提示「由于资源版权限制，仅限我馆资源服务用机阅读」。本站严格遵守访问限制，仅保存公开书目元数据，不绕过权限或提供全文下载。';
  } else if (onlineReadUrl) {
    accessType = 'online_only';
    accessLabel = '官方免费在线阅览';
    accessNote =
      '该书目在国家图书馆官方平台提供公开数字化影像在线阅览入口，不支持直接下载电子书文件；您可收藏书目到本地书架，并在需要时跳转官网阅览或关联个人合法本地文件。';
  } else {
    accessType = 'auth_required';
    accessLabel = '仅公开书目（借阅/阅览需赴官网）';
    accessNote =
      '当前页面未检测到公开直达的免登录在线阅览入口，可能需要登录国家图书馆读者账号、到馆借阅或通过 OPAC 馆藏目录查询。';
  }

  const detailUrl = `${NLC_READ_ORIGIN}/allSearch/searchDetail?searchType=${encodeURIComponent(
    params.searchType,
  )}&showType=${encodeURIComponent(params.showType)}&indexName=${encodeURIComponent(
    params.indexName,
  )}&fid=${encodeURIComponent(params.fid)}`;

  return {
    id: `${params.searchType}:${params.indexName}:${params.fid}`,
    channel: channelConfig.id,
    channelLabel: channelConfig.label,
    searchType: params.searchType,
    showType: params.showType,
    indexName: params.indexName,
    fid: params.fid,
    title,
    pinyinTitle,
    authors,
    authorDisplay: authors.length > 0 ? authors.join('；') : null,
    publisher,
    publicationDate,
    publicationPlace,
    isbn,
    holdings,
    callNumber,
    classification,
    edition,
    series,
    physicalDescription,
    subjects,
    summary,
    rawFields,
    volumes,
    detailUrl,
    onlineReadUrl,
    accessType,
    accessLabel,
    accessNote,
  };
}

export async function handleNlcSearch(
  request,
  runtimeLabel = 'cloudflare-pages-functions',
) {
  const startedAt = Date.now();
  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: '国家图书馆检索接口仅支持 GET 请求。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  const reqUrl = new URL(request.url);
  const query = (reqUrl.searchParams.get('q') || '').trim();
  const channelId = (reqUrl.searchParams.get('channel') || 'guji').trim();
  const pageRaw = reqUrl.searchParams.get('page') || '1';
  const pageNo = Number.parseInt(pageRaw, 10);

  if (!query) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'MISSING_QUERY',
      message: '请输入书名、作者或主题关键词后再检索。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  if (query.length > 100) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'QUERY_TOO_LONG',
      message: '检索关键词过长（最多 100 个字符）。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
      query: query.slice(0, 40),
    });
  }

  const channelConfig = NLC_CHANNELS[channelId];
  if (!channelConfig) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'INVALID_CHANNEL',
      message: `不支持的国家图书馆检索通道：${channelId}。`,
      detail: `Allowed: ${Object.keys(NLC_CHANNELS).join(', ')}`,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
      query,
    });
  }

  if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > 50) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'INVALID_PAGE',
      message: '页码必须是 1 到 50 之间的整数。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
      query,
    });
  }

  const upstreamUrl = new URL('/allSearch/searchList', NLC_READ_ORIGIN);
  upstreamUrl.searchParams.set('searchType', channelConfig.searchType);
  upstreamUrl.searchParams.set('showType', channelConfig.showType);
  upstreamUrl.searchParams.set('pageNo', String(pageNo));
  upstreamUrl.searchParams.set('searchWord', query);

  const fetched = await fetchNlcHtml(upstreamUrl.toString());
  if (!fetched.ok) {
    return errorResponse({
      status:
        fetched.stage === 'upstream_timeout'
          ? 504
          : fetched.stage === 'upstream_access_denied'
            ? 403
            : 502,
      stage: fetched.stage,
      code: fetched.code,
      message: fetched.message,
      detail: fetched.detail,
      upstreamStatus: fetched.upstreamStatus,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
      query,
    });
  }

  try {
    const parsed = parseSearchListHtml(fetched.html, channelConfig, pageNo);
    return jsonResponse({
      ok: true,
      source: {
        id: 'nlc-catalog',
        name: '中国国家图书馆',
        portal: '读者云门户 (read.nlc.cn)',
        channel: channelConfig.id,
        channelLabel: channelConfig.label,
        upstreamSearchUrl: upstreamUrl.toString(),
      },
      query,
      results: parsed.results,
      pagination: parsed.pagination,
      officialPortals: buildOfficialNlcPortals(query),
      meta: {
        runtime: runtimeLabel,
        upstreamDurationMs: fetched.durationMs,
        totalDurationMs: Date.now() - startedAt,
        responseBytes: fetched.responseBytes,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return errorResponse({
      status: 502,
      stage: 'response_parse',
      code: 'NLC_PARSE_ERROR',
      message: '解析国家图书馆公开检索页面结构失败，可能官网页面模板已变更。',
      detail: err instanceof Error ? err.message : String(err),
      upstreamStatus: fetched.upstreamStatus,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
      query,
    });
  }
}

export async function handleNlcDetail(
  request,
  runtimeLabel = 'cloudflare-pages-functions',
) {
  const startedAt = Date.now();
  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: '国家图书馆书目详情接口仅支持 GET 请求。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  const reqUrl = new URL(request.url);
  const searchType = (reqUrl.searchParams.get('searchType') || '').trim();
  const indexName = (reqUrl.searchParams.get('indexName') || '').trim();
  const fid = (reqUrl.searchParams.get('fid') || '').trim();
  const showTypeRaw = (reqUrl.searchParams.get('showType') || '').trim();

  const channelConfig = SEARCH_TYPE_TO_CHANNEL[searchType];
  if (!channelConfig) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'INVALID_SEARCH_TYPE',
      message: '无效或不支的国家图书馆资源库类型参数（searchType）。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  if (!VALID_INDEX_NAME_RE.test(indexName) || !VALID_FID_RE.test(fid)) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'INVALID_RECORD_IDENTIFIER',
      message: '书目记录标识参数（indexName / fid）格式无效。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  const showType = VALID_SHOW_TYPES.has(showTypeRaw)
    ? showTypeRaw
    : channelConfig.showType;

  const upstreamUrl = new URL('/allSearch/searchDetail', NLC_READ_ORIGIN);
  upstreamUrl.searchParams.set('searchType', searchType);
  upstreamUrl.searchParams.set('showType', showType);
  upstreamUrl.searchParams.set('indexName', indexName);
  upstreamUrl.searchParams.set('fid', fid);

  const fetched = await fetchNlcHtml(upstreamUrl.toString());
  if (!fetched.ok) {
    return errorResponse({
      status:
        fetched.stage === 'upstream_timeout'
          ? 504
          : fetched.stage === 'upstream_access_denied'
            ? 403
            : 502,
      stage: fetched.stage,
      code: fetched.code,
      message: fetched.message,
      detail: fetched.detail,
      upstreamStatus: fetched.upstreamStatus,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  try {
    const detail = parseDetailHtml(
      fetched.html,
      { searchType, showType, indexName, fid },
      channelConfig,
    );

    return jsonResponse({
      ok: true,
      source: {
        id: 'nlc-catalog',
        name: '中国国家图书馆',
        portal: '读者云门户 (read.nlc.cn)',
        channel: channelConfig.id,
        channelLabel: channelConfig.label,
      },
      book: detail,
      meta: {
        runtime: runtimeLabel,
        upstreamDurationMs: fetched.durationMs,
        totalDurationMs: Date.now() - startedAt,
        responseBytes: fetched.responseBytes,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return errorResponse({
      status: 502,
      stage: 'response_parse',
      code: 'NLC_DETAIL_PARSE_ERROR',
      message: '解析国家图书馆书目详情页面失败，请直接点击官方链接查看。',
      detail: err instanceof Error ? err.message : String(err),
      upstreamStatus: fetched.upstreamStatus,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }
}
