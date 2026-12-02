/**
 * General Web Book Metadata Clipper (shared/webClipper.js)
 * Multi-layer deterministic extractor:
 *   Layer 1: Schema.org JSON-LD + Microdata
 *   Layer 2: Open Graph + Book Meta + Dublin Core + Highwire/Citation + Standard Meta
 *   Layer 3: HTML Semantic Heuristic (h1 / title + Chinese & English bibliographic key-value patterns)
 *   + Strict ISBN-10 / ISBN-13 checksum validation
 *
 * Compatible with Cloudflare Pages Functions (Web Standard APIs only — zero Node built-ins)
 * and local Node dev server via server.ts.
 *
 * Security guarantees:
 * - Delegates all outbound network fetches to `safeFetchPublicHtml` (SSRF & redirect guard).
 * - Never returns raw HTML to the browser; all extracted strings are stripped and decoded safely.
 * - Never fabricates missing bibliographic metadata (unknown fields remain null / empty).
 */

import { safeFetchPublicHtml, validatePublicWebUrl } from './networkGuard.js';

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

function cleanText(raw, maxLen = 400) {
  if (!raw) return null;
  const text = decodeHtmlEntities(
    String(raw)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/?(?:span|em|strong|b|i|mark|a|small)\b[^>]*>/gi, '')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  return text.length > maxLen ? `${text.slice(0, maxLen).trim()}…` : text;
}

function isValidIsbn10(digits) {
  if (!/^[0-9]{9}[0-9X]$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i += 1) {
    const val = digits[i] === 'X' ? 10 : Number(digits[i]);
    sum += val * (10 - i);
  }
  return sum % 11 === 0;
}

function isValidIsbn13(digits) {
  if (!/^(?:978|979)[0-9]{10}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i += 1) {
    sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return sum % 10 === 0;
}

function normalizeAndValidateIsbn(raw) {
  if (!raw) return null;
  const cleaned = String(raw)
    .toUpperCase()
    .replace(/[^0-9X]/g, '');
  if (cleaned.length === 13 && isValidIsbn13(cleaned)) return cleaned;
  if (cleaned.length === 10 && isValidIsbn10(cleaned)) return cleaned;
  return null;
}

function extractValidIsbnsFromText(text) {
  if (!text) return [];
  const matches = [
    ...String(text).matchAll(
      /(?:ISBN(?:-1[03])?[:：\s]*)?((?:97[89][-\s]?)?[0-9][0-9-\s]{8,16}[0-9Xx])/gi,
    ),
  ];
  const found = [];
  for (const m of matches) {
    const valid = normalizeAndValidateIsbn(m[1]);
    if (valid && !found.includes(valid)) {
      found.push(valid);
    }
    if (found.length >= 4) break;
  }
  return found;
}

function sanitizeCoverUrl(rawUrl, baseUrl) {
  if (!rawUrl) return null;
  try {
    const resolved = new URL(String(rawUrl).trim(), baseUrl);
    // HTTPS only for cover previews to prevent mixed-content issues
    if (resolved.protocol !== 'https:') return null;
    const check = validatePublicWebUrl(resolved.toString());
    if (!check.ok) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function normalizeNameList(val) {
  if (!val) return [];
  const arr = Array.isArray(val) ? val : [val];
  const out = [];
  for (const item of arr) {
    if (!item) continue;
    if (typeof item === 'string') {
      const parts = item
        .split(/[;；\n]+/)
        .map((s) => cleanText(s, 100))
        .filter(Boolean);
      for (const p of parts) {
        if (!out.includes(p)) out.push(p);
      }
    } else if (typeof item === 'object') {
      const name = cleanText(item.name || item.title || item['@value'], 100);
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out.slice(0, 8);
}

function normalizeYearOrDate(raw) {
  const cleaned = cleanText(raw, 40);
  if (!cleaned) return null;
  const isoMatch = cleaned.match(/\b(\d{4}(?:[-/.年]\d{1,2}(?:[-/.月]\d{1,2}日?)?)?)\b/);
  return isoMatch ? isoMatch[1] : cleaned;
}

function parseAttributes(tagStr) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = re.exec(tagStr)) !== null) {
    const key = m[1].toLowerCase();
    const val = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
    attrs[key] = val;
  }
  return attrs;
}

/**
 * Layer 1A: Extract Schema.org JSON-LD objects
 */
function extractJsonLdLayer(html, baseUrl) {
  const candidates = [];
  const scriptRe =
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  let scriptCount = 0;

  while ((m = scriptRe.exec(html)) !== null && scriptCount < 12) {
    scriptCount += 1;
    const rawJson = m[1].trim();
    if (!rawJson || rawJson.length > 250000) continue;
    try {
      const parsed = JSON.parse(rawJson);
      const queue = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length > 0) {
        const node = queue.shift();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node['@graph'])) {
          queue.push(...node['@graph']);
        }
        if (node.mainEntity && typeof node.mainEntity === 'object') {
          queue.push(node.mainEntity);
        }
        const types = Array.isArray(node['@type'])
          ? node['@type'].map(String)
          : node['@type']
            ? [String(node['@type'])]
            : [];
        const lowerTypes = types.map((t) => t.toLowerCase());
        let priority = 0;
        if (lowerTypes.some((t) => t.includes('book'))) priority = 4;
        else if (lowerTypes.some((t) => t.includes('creativework') || t.includes('article')))
          priority = 3;
        else if (lowerTypes.some((t) => t.includes('product'))) priority = 2;
        else if (lowerTypes.some((t) => t.includes('webpage'))) priority = 1;

        if (priority > 0 && (node.name || node.headline || node.isbn)) {
          candidates.push({ priority, node });
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.priority - a.priority);
  const best = candidates[0].node;

  const isbns = [];
  const rawIsbns = Array.isArray(best.isbn)
    ? best.isbn
    : best.isbn
      ? [best.isbn]
      : [];
  for (const val of rawIsbns) {
    const valid = normalizeAndValidateIsbn(val);
    if (valid && !isbns.includes(valid)) isbns.push(valid);
  }
  if (Array.isArray(best.workExample)) {
    for (const ex of best.workExample.slice(0, 5)) {
      const valid = normalizeAndValidateIsbn(ex?.isbn);
      if (valid && !isbns.includes(valid)) isbns.push(valid);
    }
  }

  let imageRaw = best.image;
  if (Array.isArray(imageRaw)) imageRaw = imageRaw[0];
  if (imageRaw && typeof imageRaw === 'object') {
    imageRaw = imageRaw.url || imageRaw.contentUrl;
  }

  const subjects = [
    ...normalizeNameList(best.genre),
    ...normalizeNameList(best.keywords),
    ...normalizeNameList(best.about),
  ].slice(0, 8);

  return {
    title: cleanText(best.name || best.headline, 200),
    subtitle: cleanText(best.alternateName, 200),
    authors: normalizeNameList(best.author || best.creator),
    translators: normalizeNameList(best.translator),
    editors: normalizeNameList(best.editor),
    publisher: normalizeNameList(best.publisher)[0] || null,
    publicationYear: normalizeYearOrDate(
      best.datePublished || best.copyrightYear,
    ),
    language: cleanText(
      typeof best.inLanguage === 'object'
        ? best.inLanguage?.name || best.inLanguage?.alternateName
        : best.inLanguage,
      40,
    ),
    isbn: isbns[0] || null,
    isbns,
    description: cleanText(best.description || best.abstract, 1000),
    coverUrl: sanitizeCoverUrl(imageRaw, baseUrl),
    subjects,
    schemaType: Array.isArray(best['@type'])
      ? best['@type'].join(', ')
      : String(best['@type'] || ''),
  };
}

/**
 * Layer 1B: Extract Schema.org Microdata (itemprop)
 */
function extractMicrodataLayer(html) {
  const result = {
    title: null,
    authors: [],
    publisher: null,
    publicationYear: null,
    isbn: null,
    language: null,
    description: null,
  };

  let matchedAny = false;
  const metaPropRe = /<(?:meta|span|div|a|dd|td|p|h1|h2)\b[^>]*\bitemprop=["']([^"']+)["'][^>]*>/gi;
  let m;
  let count = 0;
  while ((m = metaPropRe.exec(html)) !== null && count < 120) {
    count += 1;
    const tag = m[0];
    const prop = m[1].toLowerCase().trim();
    const attrs = parseAttributes(tag);
    let val = attrs.content || null;
    if (!val && !tag.toLowerCase().startsWith('<meta')) {
      const endTagIdx = html.indexOf('</', m.index + tag.length);
      if (endTagIdx > -1 && endTagIdx - (m.index + tag.length) < 400) {
        val = cleanText(html.slice(m.index + tag.length, endTagIdx), 300);
      }
    }
    if (!val) continue;

    if (prop === 'name' && !result.title) {
      result.title = cleanText(val, 200);
      matchedAny = true;
    } else if (prop === 'author' || prop === 'creator') {
      const cleaned = cleanText(val, 100);
      if (cleaned && !result.authors.includes(cleaned)) {
        result.authors.push(cleaned);
        matchedAny = true;
      }
    } else if (prop === 'publisher' && !result.publisher) {
      result.publisher = cleanText(val, 120);
      matchedAny = true;
    } else if ((prop === 'datepublished' || prop === 'copyrightyear') && !result.publicationYear) {
      result.publicationYear = normalizeYearOrDate(val);
      matchedAny = true;
    } else if (prop === 'isbn' && !result.isbn) {
      const valid = normalizeAndValidateIsbn(val);
      if (valid) {
        result.isbn = valid;
        matchedAny = true;
      }
    } else if (prop === 'inlanguage' && !result.language) {
      result.language = cleanText(val, 40);
      matchedAny = true;
    } else if (prop === 'description' && !result.description) {
      result.description = cleanText(val, 800);
      matchedAny = true;
    }
  }

  return matchedAny ? result : null;
}

/**
 * Layer 2: Open Graph, Dublin Core, Citation, and Standard Meta Tags
 */
function extractMetaLayer(html, baseUrl) {
  const headEnd = html.search(/<\/head>/i);
  const metaScope = headEnd > -1 ? html.slice(0, headEnd + 7) : html.slice(0, 60000);

  const map = new Map();
  const multiMap = new Map();

  const metaRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(metaScope)) !== null) {
    const attrs = parseAttributes(m[0]);
    const key = (attrs.property || attrs.name || '').toLowerCase().trim();
    const content = attrs.content ? attrs.content.trim() : '';
    if (!key || !content) continue;
    if (!map.has(key)) map.set(key, content);
    if (!multiMap.has(key)) multiMap.set(key, []);
    multiMap.get(key).push(content);
  }

  // Canonical link
  let canonicalUrl = null;
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(metaScope)) !== null) {
    const attrs = parseAttributes(m[0]);
    if (attrs.rel && attrs.rel.toLowerCase().split(/\s+/).includes('canonical') && attrs.href) {
      try {
        const resolved = new URL(attrs.href, baseUrl).toString();
        if (validatePublicWebUrl(resolved).ok) {
          canonicalUrl = resolved;
        }
      } catch {
        // ignore
      }
      break;
    }
  }

  const htmlLang = html.match(/<html\b[^>]*\blang=["']([^"']+)["']/i)?.[1] || null;

  const authors = [
    ...(multiMap.get('citation_author') || []),
    ...(multiMap.get('book:author') || []),
    ...(multiMap.get('dc.creator') || []),
    ...(multiMap.get('dcterms.creator') || []),
    ...(multiMap.get('author') || []),
  ]
    .flatMap((v) => normalizeNameList(v))
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .slice(0, 8);

  const isbnCandidates = [
    ...(multiMap.get('book:isbn') || []),
    ...(multiMap.get('citation_isbn') || []),
    ...(multiMap.get('dc.identifier') || []),
    ...(multiMap.get('og:isbn') || []),
  ];
  const isbns = [];
  for (const raw of isbnCandidates) {
    for (const valid of extractValidIsbnsFromText(raw)) {
      if (!isbns.includes(valid)) isbns.push(valid);
    }
  }

  const subjects = [
    ...(multiMap.get('book:tag') || []),
    ...(multiMap.get('dc.subject') || []),
    ...(multiMap.get('keywords') || []).flatMap((k) => k.split(/[,，、;；]+/)),
  ]
    .map((s) => cleanText(s, 40))
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .slice(0, 8);

  const title = cleanText(
    map.get('citation_title') ||
      map.get('dc.title') ||
      map.get('dcterms.title') ||
      map.get('og:title') ||
      map.get('twitter:title'),
    200,
  );

  const description = cleanText(
    map.get('dc.description') ||
      map.get('dcterms.description') ||
      map.get('og:description') ||
      map.get('twitter:description') ||
      map.get('description'),
    1000,
  );

  const publisher = cleanText(
    map.get('citation_publisher') ||
      map.get('dc.publisher') ||
      map.get('dcterms.publisher') ||
      map.get('book:publisher'),
    120,
  );

  const publicationYear = normalizeYearOrDate(
    map.get('citation_publication_date') ||
      map.get('book:release_date') ||
      map.get('dc.date') ||
      map.get('dcterms.issued') ||
      map.get('article:published_time'),
  );

  const language = cleanText(
    map.get('citation_language') ||
      map.get('dc.language') ||
      map.get('og:locale') ||
      htmlLang,
    30,
  );

  const siteName = cleanText(map.get('og:site_name') || map.get('application-name'), 80);
  const coverUrl = sanitizeCoverUrl(
    map.get('og:image') || map.get('twitter:image'),
    baseUrl,
  );

  const hasAny = Boolean(
    title || description || authors.length || publisher || isbns.length || coverUrl,
  );

  return {
    hasAny,
    hasOg: Boolean(map.get('og:title') || map.get('og:description') || map.get('og:site_name')),
    hasDublinCore: Boolean(map.get('dc.title') || map.get('dc.creator') || map.get('citation_title')),
    title,
    authors,
    publisher,
    publicationYear,
    isbn: isbns[0] || null,
    isbns,
    language,
    description,
    siteName,
    coverUrl,
    canonicalUrl,
    subjects,
  };
}

/**
 * Layer 3: HTML Semantic & Bibliographic Pattern Heuristic
 */
function stripSiteSuffix(rawTitle, siteName, hostname) {
  if (!rawTitle) return null;
  let t = rawTitle.trim();
  const suffixes = [
    siteName,
    hostname,
    '维基百科，自由的百科全书',
    'Wikipedia',
    '维基文库，自由的图书馆',
    'Wikisource',
    'Open Library',
    '豆瓣',
    'Project Gutenberg',
  ].filter(Boolean);

  for (const s of suffixes) {
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`\\s*[-–—|_·:：]\\s*${escaped}\\s*$`, 'i'), '');
    t = t.replace(new RegExp(`\\s*[（(]\\s*${escaped}\\s*[）)]\\s*$`, 'i'), '');
  }
  return t.trim() || rawTitle.trim();
}

function isBotChallengePage(html, title) {
  const t = String(title || '').toLowerCase().trim();
  const challengeTitles = [
    '人机验证',
    'just a moment',
    'attention required',
    'verify you are human',
    'checking your browser',
    'are you a robot',
    'bot verification',
    'security check',
    'access denied',
    'ddos-guard',
  ];
  if (challengeTitles.some((kw) => t === kw || t.startsWith(`${kw} `) || t.includes(kw))) {
    return true;
  }
  const lowerHead = html.slice(0, 6000).toLowerCase();
  if (
    lowerHead.includes('cf-browser-verification') ||
    lowerHead.includes('challenge-platform') ||
    lowerHead.includes('g-recaptcha') && html.length < 12000
  ) {
    return true;
  }
  return false;
}

function extractHeuristicLayer(html, siteName, hostname) {
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, '');
  const titleTag = cleanText(cleanHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1], 220);
  const h1Tag = cleanText(cleanHtml.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1], 200);

  // Support library catalog cards (e.g. read.nlc.cn) that expose book title inside a detail card without <h1>
  let catalogCardTitle = null;
  const bookCardIdx = cleanHtml.indexOf('SZZY2018_Book');
  if (bookCardIdx > -1) {
    const scope = cleanHtml.slice(bookCardIdx, bookCardIdx + 3000);
    catalogCardTitle =
      cleanText(scope.match(/<input[^>]+id=["']title["'][^>]+value=["']([^"']*)["']/i)?.[1], 200) ||
      cleanText(scope.match(/<div[^>]+class=["']title["'][^>]*>([\s\S]*?)<\/div>/i)?.[1], 200);
  }

  const title = stripSiteSuffix(
    h1Tag || catalogCardTitle || titleTag,
    siteName,
    hostname,
  );

  // Strip scripts, styles, nav, footer to produce clean readable text lines
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = bodyMatch ? bodyMatch[1] : html;
  const plainLines = decodeHtmlEntities(
    bodyHtml
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(?:script|style|noscript|svg|iframe)\b[\s\S]*?<\/(?:script|style|noscript|svg|iframe)>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|dd|dt|h[1-6]|br|label|section|article)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\u00a0/g, ' ')
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 2 && line.length <= 260)
    .slice(0, 400);

  const joinedText = plainLines.join('\n');
  const isbns = extractValidIsbnsFromText(joinedText);

  const matchField = (patterns) => {
    for (const line of plainLines) {
      for (const re of patterns) {
        const m = line.match(re);
        if (m && m[1]) {
          const val = cleanText(m[1], 120);
          if (val && val.length >= 1) return val;
        }
      }
    }
    return null;
  };

  const authorRaw = matchField([
    /^(?:作者|责任者|著\s*者|编\s*者)\s*[:：]\s*(.+)$/,
    /^(?:Author|Authors|By)\s*[:：]\s*(.+)$/i,
  ]);
  const translatorRaw = matchField([
    /^(?:译\s*者|翻译)\s*[:：]\s*(.+)$/,
    /^(?:Translator|Translated by)\s*[:：]\s*(.+)$/i,
  ]);
  const publisher = matchField([
    /^(?:出版社|出版者|出版机构|发行者)\s*[:：]\s*(.+)$/,
    /^(?:Publisher)\s*[:：]\s*(.+)$/i,
  ]);
  const publicationYear = normalizeYearOrDate(
    matchField([
      /^(?:出版年|出版时间|出版日期|初版时间)\s*[:：]\s*(.+)$/,
      /^(?:Published|Publication date|Release Date|First published)\s*[:：]\s*(.+)$/i,
    ]),
  );
  const holdings = matchField([
    /^(?:馆藏信息|索书号|善本书号|典藏号|Call Number)\s*[:：]\s*(.+)$/i,
  ]);

  // First substantial paragraph as fallback description
  let description = null;
  for (const line of plainLines) {
    if (line.length >= 45 && !line.includes('cookie') && !line.includes('JavaScript')) {
      description = line.slice(0, 420);
      break;
    }
  }

  return {
    title,
    authors: normalizeNameList(authorRaw),
    translators: normalizeNameList(translatorRaw),
    publisher,
    publicationYear,
    isbn: isbns[0] || null,
    isbns,
    holdings,
    description,
  };
}

function mergeLayers({ jsonLd, microdata, meta, heuristic, finalUrl, hostname }) {
  const provenance = {};
  const layersUsed = [];

  if (jsonLd) layersUsed.push('Schema.org JSON-LD');
  if (microdata) layersUsed.push('Schema.org Microdata');
  if (meta?.hasDublinCore) layersUsed.push('Dublin Core / Citation');
  if (meta?.hasOg) layersUsed.push('Open Graph');
  else if (meta?.hasAny) layersUsed.push('HTML Meta');
  layersUsed.push('HTML 语义启发式');

  const pick = (field, candidates) => {
    for (const [layer, value] of candidates) {
      if (Array.isArray(value) ? value.length > 0 : Boolean(value)) {
        provenance[field] = layer;
        return value;
      }
    }
    return Array.isArray(candidates[0]?.[1]) ? [] : null;
  };

  const title = pick('title', [
    ['json-ld', jsonLd?.title],
    ['microdata', microdata?.title],
    ['meta', meta?.title ? stripSiteSuffix(meta.title, meta.siteName, hostname) : null],
    ['heuristic', heuristic?.title],
  ]);

  const authors = pick('authors', [
    ['json-ld', jsonLd?.authors || []],
    ['microdata', microdata?.authors || []],
    ['meta', meta?.authors || []],
    ['heuristic', heuristic?.authors || []],
  ]);

  const translators = pick('translators', [
    ['json-ld', jsonLd?.translators || []],
    ['heuristic', heuristic?.translators || []],
  ]);

  const editors = pick('editors', [['json-ld', jsonLd?.editors || []]]);

  const publisher = pick('publisher', [
    ['json-ld', jsonLd?.publisher],
    ['microdata', microdata?.publisher],
    ['meta', meta?.publisher],
    ['heuristic', heuristic?.publisher],
  ]);

  const publicationYear = pick('publicationYear', [
    ['json-ld', jsonLd?.publicationYear],
    ['microdata', microdata?.publicationYear],
    ['meta', meta?.publicationYear],
    ['heuristic', heuristic?.publicationYear],
  ]);

  const allIsbns = [
    ...(jsonLd?.isbns || []),
    ...(microdata?.isbn ? [microdata.isbn] : []),
    ...(meta?.isbns || []),
    ...(heuristic?.isbns || []),
  ].filter((v, idx, arr) => arr.indexOf(v) === idx);

  const isbn = pick('isbn', [
    ['json-ld', jsonLd?.isbn],
    ['microdata', microdata?.isbn],
    ['meta', meta?.isbn],
    ['heuristic', heuristic?.isbn],
  ]);

  const language = pick('language', [
    ['json-ld', jsonLd?.language],
    ['microdata', microdata?.language],
    ['meta', meta?.language],
  ]);

  const description = pick('description', [
    ['json-ld', jsonLd?.description],
    ['microdata', microdata?.description],
    ['meta', meta?.description],
    ['heuristic', heuristic?.description],
  ]);

  const coverUrl = pick('coverUrl', [
    ['json-ld', jsonLd?.coverUrl],
    ['meta', meta?.coverUrl],
  ]);

  const subjects = [
    ...(jsonLd?.subjects || []),
    ...(meta?.subjects || []),
  ]
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .slice(0, 8);

  const sourceName = meta?.siteName || hostname;

  // Score extraction quality honestly
  let score = 0;
  if (title) score += 2;
  if (authors.length > 0) score += 2;
  if (isbn) score += 2;
  if (publisher) score += 1;
  if (publicationYear) score += 1;
  if (description) score += 1;
  if (jsonLd || microdata || meta?.hasDublinCore) score += 1;

  const confidence = score >= 6 ? 'high' : score >= 3 ? 'medium' : 'low';

  return {
    title: title || hostname,
    subtitle: jsonLd?.subtitle || null,
    authors,
    authorDisplay: authors.length > 0 ? authors.join('；') : null,
    translators,
    editors,
    publisher,
    publicationYear,
    isbn,
    isbns: allIsbns.slice(0, 4),
    language,
    description,
    coverUrl,
    subjects,
    holdings: heuristic?.holdings || null,
    sourceUrl: meta?.canonicalUrl || finalUrl,
    finalUrl,
    sourceDomain: hostname,
    sourceName,
    layersUsed,
    provenance,
    confidence,
    accessType: 'online_only',
    accessNote:
      '该记录通过通用网页采集器提取自公开网页元数据；请确认信息准确后再收藏到本地书架，可随时跳转原网页查看或后续关联个人合法本地电子书。',
  };
}

export async function handleWebClipperExtract(
  request,
  runtimeLabel = 'cloudflare-pages-functions',
  options = {},
) {
  const startedAt = Date.now();
  if (request.method !== 'POST' && request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: '通用网页采集接口仅支持 POST 或 GET 请求。',
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }

  let targetUrl = '';
  if (request.method === 'GET') {
    const reqUrl = new URL(request.url);
    targetUrl = (reqUrl.searchParams.get('url') || '').trim();
  } else {
    try {
      const body = await request.json();
      targetUrl = typeof body?.url === 'string' ? body.url.trim() : '';
    } catch {
      return errorResponse({
        status: 400,
        stage: 'parameter_validation',
        code: 'INVALID_JSON_BODY',
        message: '请求体必须为合法 JSON，且包含 url 字段。',
        durationMs: Date.now() - startedAt,
        runtime: runtimeLabel,
      });
    }
  }

  const fetched = await safeFetchPublicHtml(targetUrl, {
    dnsCheck: options.dnsCheck,
  });

  if (!fetched.ok) {
    const status =
      fetched.stage === 'url_validation'
        ? 400
        : fetched.stage === 'upstream_timeout'
          ? 504
          : fetched.stage === 'upstream_access_denied'
            ? 403
            : fetched.stage === 'content_type_rejected'
              ? 415
              : 502;
    return errorResponse({
      status,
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
    const jsonLd = extractJsonLdLayer(fetched.html, fetched.finalUrl);
    const microdata = extractMicrodataLayer(fetched.html);
    const meta = extractMetaLayer(fetched.html, fetched.finalUrl);
    const heuristic = extractHeuristicLayer(
      fetched.html,
      meta?.siteName,
      fetched.hostname,
    );

    const extracted = mergeLayers({
      jsonLd,
      microdata,
      meta,
      heuristic,
      finalUrl: fetched.finalUrl,
      hostname: fetched.hostname,
    });

    if (isBotChallengePage(fetched.html, extracted.title)) {
      return errorResponse({
        status: 403,
        stage: 'upstream_access_denied',
        code: 'BOT_CHALLENGE_DETECTED',
        message:
          '目标网页返回了人机验证或反爬挑战页，本站严格遵守网站访问规则，不绕过反爬校验。如为 Open Library 书籍，请使用「书源检索 → 国际开放书目」直接通过官方 API 检索。',
        detail: `Detected verification title: ${extracted.title}`,
        upstreamStatus: fetched.upstreamStatus,
        durationMs: Date.now() - startedAt,
        runtime: runtimeLabel,
      });
    }

    return jsonResponse({
      ok: true,
      extracted,
      meta: {
        runtime: runtimeLabel,
        upstreamDurationMs: fetched.durationMs,
        totalDurationMs: Date.now() - startedAt,
        responseBytes: fetched.responseBytes,
        upstreamStatus: fetched.upstreamStatus,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return errorResponse({
      status: 502,
      stage: 'response_parse',
      code: 'CLIPPER_PARSE_ERROR',
      message: '解析目标网页书目结构时发生异常，请尝试手动补充或更换网页链接。',
      detail: err instanceof Error ? err.message : String(err),
      upstreamStatus: fetched.upstreamStatus,
      durationMs: Date.now() - startedAt,
      runtime: runtimeLabel,
    });
  }
}
