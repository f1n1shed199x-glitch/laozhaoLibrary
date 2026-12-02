/**
 * Shared Open Library (openlibrary.org / Internet Archive) public catalog proxy module.
 * Built for Stage E as the legal, officially documented international catalog & ISBN
 * alternative alongside the Z-Library compliance boundary assessment.
 *
 * Compatible with Cloudflare Pages Functions (Web Standard APIs only — zero Node built-ins)
 * and local Node dev server via server.ts.
 *
 * Security & Compliance guarantees:
 * - Strictly locked to `https://openlibrary.org` official public JSON API.
 * - Never proxies shadow libraries, never accepts arbitrary URLs, never forwards user credentials.
 * - Enforces 12s timeout and 2 MB response size cap.
 */

const OPENLIBRARY_ORIGIN = 'https://openlibrary.org';
const ALLOWED_HOSTS = new Set(['openlibrary.org']);
const UPSTREAM_TIMEOUT_MS = 12000;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
const USER_AGENT =
  'PersonalDigitalLibrary/1.0 (CloudflarePagesFunctions; OpenCatalogClient)';

const VALID_MODES = new Set(['keyword', 'isbn', 'author']);
const VALID_LANGS = new Set(['all', 'chi', 'eng']);
const VALID_WORK_ID_RE = /^OL[0-9]{1,12}W$/;
const VALID_IA_ID_RE = /^[a-zA-Z0-9._-]{1,120}$/;

const SEARCH_FIELDS = [
  'key',
  'title',
  'subtitle',
  'author_name',
  'first_publish_year',
  'publisher',
  'isbn',
  'language',
  'subject',
  'edition_count',
  'ebook_access',
  'ia',
].join(',');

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
        runtime,
        timestamp: new Date().toISOString(),
      },
    },
    status,
  );
}

async function fetchOpenLibraryJson(targetUrl) {
  const startedAt = Date.now();
  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    return {
      ok: false,
      stage: 'parameter_validation',
      code: 'INVALID_UPSTREAM_URL',
      message: '构造的 Open Library 请求地址无效。',
      detail: null,
      upstreamStatus: null,
      durationMs: Date.now() - startedAt,
    };
  }

  if (
    parsedUrl.protocol !== 'https:' ||
    !ALLOWED_HOSTS.has(parsedUrl.hostname.toLowerCase())
  ) {
    return {
      ok: false,
      stage: 'parameter_validation',
      code: 'DISALLOWED_UPSTREAM_HOST',
      message: '禁止访问非 Open Library 白名单域名。',
      detail: parsedUrl.hostname,
      upstreamStatus: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const res = await fetch(parsedUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'application/json',
      },
    });

    if (res.status === 404) {
      return {
        ok: false,
        stage: 'upstream_http_error',
        code: 'WORK_NOT_FOUND',
        message: 'Open Library 未找到对应的书目记录。',
        detail: 'HTTP 404',
        upstreamStatus: 404,
        durationMs: Date.now() - startedAt,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        stage: 'upstream_http_error',
        code: 'UPSTREAM_HTTP_ERROR',
        message: `Open Library 接口返回异常状态码（HTTP ${res.status}）。`,
        detail: `HTTP ${res.status} ${res.statusText || ''}`.trim(),
        upstreamStatus: res.status,
        durationMs: Date.now() - startedAt,
      };
    }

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
            message: 'Open Library 响应体积超过 2 MB 安全上限，已中止读取。',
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
          message: 'Open Library 响应体积超过 2 MB 安全上限。',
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

    const text = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    const data = JSON.parse(text);

    return {
      ok: true,
      data,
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
        ? `请求 Open Library 公开书目超时（超过 ${UPSTREAM_TIMEOUT_MS / 1000} 秒），请稍后重试。`
        : '无法连接到 Open Library 公开 API（openlibrary.org）。',
      detail: err instanceof Error ? err.message : String(err),
      upstreamStatus: null,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function classifyAccess(ebookAccess, iaIds, workUrl) {
  const firstValidIa = Array.isArray(iaIds)
    ? iaIds.find((id) => typeof id === 'string' && VALID_IA_ID_RE.test(id))
    : null;

  if (ebookAccess === 'public') {
    return {
      accessType: 'public_downloadable',
      accessLabel: '公开域 / 开放电子本',
      accessNote:
        'Open Library / Internet Archive 标注该书为公开域或全开放获取，可前往官方详情页合法在线阅读或下载开放格式。',
      onlineReadUrl: firstValidIa
        ? `https://archive.org/details/${encodeURIComponent(firstValidIa)}`
        : workUrl,
    };
  }

  if (ebookAccess === 'borrowable') {
    return {
      accessType: 'auth_required',
      accessLabel: '需登录 Open Library 免费借阅',
      accessNote:
        '该书在 Open Library / Internet Archive 属于受控数字借阅馆藏，需前往官网登录个人账号按馆藏规则借阅，本站不绕过借阅限制。',
      onlineReadUrl: workUrl,
    };
  }

  return {
    accessType: 'auth_required',
    accessLabel: '仅公开书目与 ISBN 元数据',
    accessNote:
      'Open Library 当前仅开放该书的书目、出版与 ISBN 元数据（无公开域全文）。您可以收藏书目到本地书架，并关联您合法取得的本地电子书文件。',
    onlineReadUrl: null,
  };
}

function normalizeWorkId(rawKey) {
  if (typeof rawKey !== 'string') return null;
  const cleaned = rawKey.replace(/^\/works\//, '').trim();
  return VALID_WORK_ID_RE.test(cleaned) ? cleaned : null;
}

function pickBestIsbns(rawIsbns) {
  if (!Array.isArray(rawIsbns)) return [];
  const valid = rawIsbns
    .map((v) => String(v || '').trim())
    .filter((v) => /^[0-9Xx-]{10,17}$/.test(v));
  // Prefer ISBN-13 first, then ISBN-10, capped at 5
  const isbn13 = valid.filter((v) => v.replace(/-/g, '').length === 13);
  const isbn10 = valid.filter((v) => v.replace(/-/g, '').length === 10);
  return [...new Set([...isbn13, ...isbn10])].slice(0, 5);
}

export async function handleOpenLibrarySearch(
  request,
  runtimeLabel = 'cloudflare-pages-functions',
) {
  const startedAt = Date.now();
  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: 'Open Library 书目检索接口仅支持 GET 请求。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  const reqUrl = new URL(request.url);
  const query = (reqUrl.searchParams.get('q') || '').trim();
  const mode = (reqUrl.searchParams.get('mode') || 'keyword').trim();
  const lang = (reqUrl.searchParams.get('lang') || 'all').trim();
  const pageNo = Number.parseInt(reqUrl.searchParams.get('page') || '1', 10);
  const limit = Number.parseInt(reqUrl.searchParams.get('limit') || '12', 10);

  if (!query) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'MISSING_QUERY',
      message: '请输入书名、作者或 ISBN 后再检索。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  if (query.length > 120) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'QUERY_TOO_LONG',
      message: '检索关键词过长（最多 120 个字符）。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  if (!VALID_MODES.has(mode)) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'INVALID_MODE',
      message: `不支持的检索模式：${mode}。`,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  if (!VALID_LANGS.has(lang)) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'INVALID_LANG',
      message: `不支持的语言筛选：${lang}。`,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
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
    });
  }

  const safeLimit = Number.isInteger(limit)
    ? Math.min(20, Math.max(1, limit))
    : 12;

  const upstreamUrl = new URL('/search.json', OPENLIBRARY_ORIGIN);
  if (mode === 'isbn') {
    const cleanIsbn = query.replace(/[^0-9Xx]/g, '');
    if (cleanIsbn.length < 10 || cleanIsbn.length > 13) {
      return errorResponse({
        status: 400,
        stage: 'parameter_validation',
        code: 'INVALID_ISBN',
        message: '请输入有效的 10 位或 13 位 ISBN 号码（可包含连字符）。',
        durationMs: Date.now() - startedAt,
        runtime: runtimeLabel,
      });
    }
    upstreamUrl.searchParams.set('isbn', cleanIsbn);
  } else if (mode === 'author') {
    upstreamUrl.searchParams.set('author', query);
  } else {
    upstreamUrl.searchParams.set('q', query);
  }

  if (lang !== 'all') {
    upstreamUrl.searchParams.set('language', lang);
  }
  upstreamUrl.searchParams.set('page', String(pageNo));
  upstreamUrl.searchParams.set('limit', String(safeLimit));
  upstreamUrl.searchParams.set('fields', SEARCH_FIELDS);

  const fetched = await fetchOpenLibraryJson(upstreamUrl.toString());
  if (!fetched.ok) {
    return errorResponse({
      status: fetched.stage === 'upstream_timeout' ? 504 : 502,
      stage: fetched.stage,
      code: fetched.code,
      message: fetched.message,
      detail: fetched.detail,
      upstreamStatus: fetched.upstreamStatus,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  const docs = Array.isArray(fetched.data?.docs) ? fetched.data.docs : [];
  const totalHits =
    typeof fetched.data?.numFound === 'number' ? fetched.data.numFound : docs.length;
  const totalPages = Math.max(1, Math.min(50, Math.ceil(totalHits / safeLimit)));

  const results = [];
  for (const doc of docs) {
    const workId = normalizeWorkId(doc?.key);
    if (!workId) continue;

    const title = String(doc.title || '').trim();
    if (!title) continue;

    const workUrl = `${OPENLIBRARY_ORIGIN}/works/${workId}`;
    const authors = Array.isArray(doc.author_name)
      ? doc.author_name
          .map((a) => String(a || '').trim())
          .filter(Boolean)
          .slice(0, 6)
      : [];
    const publishers = Array.isArray(doc.publisher)
      ? [...new Set(doc.publisher.map((p) => String(p || '').trim()).filter(Boolean))].slice(
          0,
          4,
        )
      : [];
    const isbns = pickBestIsbns(doc.isbn);
    const languages = Array.isArray(doc.language)
      ? [...new Set(doc.language.map((l) => String(l || '').trim()).filter(Boolean))].slice(
          0,
          5,
        )
      : [];
    const subjects = Array.isArray(doc.subject)
      ? doc.subject
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .slice(0, 8)
      : [];

    const access = classifyAccess(doc.ebook_access, doc.ia, workUrl);

    results.push({
      workId,
      title,
      subtitle: typeof doc.subtitle === 'string' && doc.subtitle.trim() ? doc.subtitle.trim() : null,
      authors,
      authorDisplay: authors.length > 0 ? authors.join('；') : null,
      firstPublishYear:
        typeof doc.first_publish_year === 'number' ? String(doc.first_publish_year) : null,
      publishers,
      publisherDisplay: publishers.length > 0 ? publishers[0] : null,
      isbns,
      primaryIsbn: isbns[0] || null,
      languages,
      subjects,
      editionCount: typeof doc.edition_count === 'number' ? doc.edition_count : 0,
      ebookAccessRaw: typeof doc.ebook_access === 'string' ? doc.ebook_access : 'no_ebook',
      detailUrl: workUrl,
      onlineReadUrl: access.onlineReadUrl,
      accessType: access.accessType,
      accessLabel: access.accessLabel,
      accessNote: access.accessNote,
    });
  }

  return jsonResponse({
    ok: true,
    source: {
      id: 'openlibrary',
      name: 'Open Library 国际开放书目',
      domain: 'openlibrary.org',
      mode,
      lang,
    },
    query,
    results,
    pagination: {
      page: pageNo,
      pageSize: safeLimit,
      totalHits,
      totalPages,
      hasPrev: pageNo > 1,
      hasNext: pageNo < totalPages && results.length > 0,
    },
    meta: {
      runtime: runtimeLabel,
      upstreamDurationMs: fetched.durationMs,
      totalDurationMs: Date.now() - startedAt,
      responseBytes: fetched.responseBytes,
      timestamp: new Date().toISOString(),
    },
  });
}

export async function handleOpenLibraryWork(
  request,
  runtimeLabel = 'cloudflare-pages-functions',
) {
  const startedAt = Date.now();
  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: 'Open Library 书目详情接口仅支持 GET 请求。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  const reqUrl = new URL(request.url);
  const workId = (reqUrl.searchParams.get('workId') || '').trim();
  if (!VALID_WORK_ID_RE.test(workId)) {
    return errorResponse({
      status: 400,
      stage: 'parameter_validation',
      code: 'INVALID_WORK_ID',
      message: 'Open Library 作品编号格式无效（示例：OL17267881W）。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  const upstreamUrl = `${OPENLIBRARY_ORIGIN}/works/${workId}.json`;
  const fetched = await fetchOpenLibraryJson(upstreamUrl);
  if (!fetched.ok) {
    return errorResponse({
      status:
        fetched.stage === 'upstream_timeout'
          ? 504
          : fetched.upstreamStatus === 404
            ? 404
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

  const rawDesc = fetched.data?.description;
  const description =
    typeof rawDesc === 'string'
      ? rawDesc.trim()
      : rawDesc && typeof rawDesc === 'object' && typeof rawDesc.value === 'string'
        ? rawDesc.value.trim()
        : null;

  const subjects = Array.isArray(fetched.data?.subjects)
    ? fetched.data.subjects
        .map((s) => String(s || '').trim())
        .filter((s) => s.length > 0 && s.length <= 60)
        .slice(0, 12)
    : [];

  return jsonResponse({
    ok: true,
    work: {
      workId,
      title: String(fetched.data?.title || '').trim() || workId,
      description: description ? description.slice(0, 1500) : null,
      subjects,
      firstPublishDate:
        typeof fetched.data?.first_publish_date === 'string'
          ? fetched.data.first_publish_date.trim()
          : null,
      detailUrl: `${OPENLIBRARY_ORIGIN}/works/${workId}`,
    },
    meta: {
      runtime: runtimeLabel,
      upstreamDurationMs: fetched.durationMs,
      totalDurationMs: Date.now() - startedAt,
      responseBytes: fetched.responseBytes,
      timestamp: new Date().toISOString(),
    },
  });
}
