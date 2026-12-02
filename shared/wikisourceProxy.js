/**
 * Shared Chinese Wikisource MediaWiki API proxy & structured book parser core.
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
const MAX_TEXT_BLOCKS = 900;
const MAX_CHAPTERS = 400;

// MediaWiki disallowed page title characters plus ASCII control chars
const INVALID_TITLE_PATTERN = /[\u0000-\u001F\u007F<>[\]{}|#]/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/g;

// Navigation lines commonly placed at top/bottom of Wikisource chapter pages
const CHAPTER_NAV_LINE_PATTERN =
  /^((回目录|回目錄|返回目录|返回目錄|目录|目錄|上一回|下一回|上一章|下一章|上一篇|下一篇|上一卷|下一卷|前一回|後一回|后一回|前一篇|後一篇|后一篇|上一节|下一节|上一節|下一節|▲|↑|←|→|«|»|\|)\s*)+$/;

const NON_CONTENT_NAMESPACES = [
  'Author:',
  'Portal:',
  'Special:',
  'Template:',
  'Help:',
  'Category:',
  'Talk:',
  'Index:',
  'Page:',
  'Wikisource:',
  'File:',
  'Image:',
  'MediaWiki:',
  'User:',
  'Module:',
  '作者:',
  '分类:',
  '分類:',
  '模板:',
  '帮助:',
  '幫助:',
  '特殊:',
  '维基文库:',
  '維基文庫:',
];

const DYNASTY_PATTERNS = [
  '先秦',
  '春秋',
  '戰國',
  '战国',
  '秦',
  '西漢',
  '西汉',
  '東漢',
  '东汉',
  '漢',
  '汉',
  '三國',
  '三国',
  '西晉',
  '西晋',
  '東晉',
  '东晋',
  '晉',
  '晋',
  '南北朝',
  '隋',
  '唐',
  '五代',
  '北宋',
  '南宋',
  '宋',
  '遼',
  '辽',
  '金',
  '元',
  '明',
  '清',
  '民國',
  '民国',
  '現代',
  '现代',
];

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
 * Extract the inner HTML of the first balanced element matching tagName + predicate.
 */
function extractFirstBalancedElement(html, tagName, openTagPredicate) {
  const lowerTag = tagName.toLowerCase();
  const openToken = `<${lowerTag}`;
  const closeToken = `</${lowerTag}`;
  const lowerHtml = html.toLowerCase();

  let cursor = 0;
  while (cursor < html.length) {
    const startIdx = lowerHtml.indexOf(openToken, cursor);
    if (startIdx === -1) return null;

    const nextChar = lowerHtml[startIdx + openToken.length];
    if (nextChar && !/[\s>/]/.test(nextChar)) {
      cursor = startIdx + openToken.length;
      continue;
    }

    const openEnd = html.indexOf('>', startIdx);
    if (openEnd === -1) return null;

    const openTagStr = html.slice(startIdx, openEnd + 1);
    if (openTagPredicate && !openTagPredicate(openTagStr)) {
      cursor = openEnd + 1;
      continue;
    }

    if (openTagStr.endsWith('/>')) return '';

    let depth = 1;
    let scan = openEnd + 1;
    while (depth > 0 && scan < html.length) {
      const nextOpen = lowerHtml.indexOf(openToken, scan);
      const nextClose = lowerHtml.indexOf(closeToken, scan);

      if (nextClose === -1) {
        return html.slice(openEnd + 1);
      }

      if (nextOpen !== -1 && nextOpen < nextClose) {
        const boundary = lowerHtml[nextOpen + openToken.length];
        const nestedEnd = html.indexOf('>', nextOpen);
        if (nestedEnd === -1) return html.slice(openEnd + 1);
        if (!boundary || /[\s>/]/.test(boundary)) {
          const nestedTag = html.slice(nextOpen, nestedEnd + 1);
          if (!nestedTag.endsWith('/>')) {
            depth += 1;
          }
        }
        scan = nestedEnd + 1;
      } else {
        const closeEnd = html.indexOf('>', nextClose);
        if (closeEnd === -1) return html.slice(openEnd + 1);
        depth -= 1;
        if (depth === 0) {
          return html.slice(openEnd + 1, nextClose);
        }
        scan = closeEnd + 1;
      }
    }
    return html.slice(openEnd + 1);
  }

  return null;
}

/**
 * Remove balanced HTML elements matching a predicate on opening tags.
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

    if (openTagStr.endsWith('/>')) {
      cursor = openEnd + 1;
      continue;
    }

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
 * Strip Wikisource UI chrome (headerContainer, navboxes, sister links, scripts,
 * styles, reference superscripts, license footer) while preserving body HTML.
 */
function stripWikisourceChrome(rawHtml) {
  let cleaned = rawHtml || '';

  cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, '');
  cleaned = removeElementsByTagAndMatcher(cleaned, 'script');
  cleaned = removeElementsByTagAndMatcher(cleaned, 'style');
  cleaned = removeElementsByTagAndMatcher(cleaned, 'noscript');

  const chromeDivPattern =
    /\b(headerContainer|plainSister|ws-noexport|noprint|mw-editsection|toc|navbox|licenseContainer|footertemplate|catlinks|mw-references-wrap|printfooter)\b/i;
  cleaned = removeElementsByTagAndMatcher(cleaned, 'div', (tag) =>
    chromeDivPattern.test(tag),
  );
  cleaned = removeElementsByTagAndMatcher(cleaned, 'table', (tag) =>
    /headerContainer|navbox|noprint|ws-noexport|metadata|infobox|collapsible/i.test(
      tag,
    ),
  );
  cleaned = removeElementsByTagAndMatcher(cleaned, 'ul', (tag) =>
    /plainSister|noprint/i.test(tag),
  );
  cleaned = removeElementsByTagAndMatcher(cleaned, 'sup', (tag) =>
    /reference/i.test(tag),
  );

  return cleaned;
}

/**
 * Extract author(s), dynasty, and edition summary from Wikisource #headerContainer.
 */
function extractHeaderMetadata(rawHtml, categories = []) {
  const headerHtml = extractFirstBalancedElement(rawHtml || '', 'div', (tag) =>
    /id=["']headerContainer["']/i.test(tag),
  );

  const authors = [];
  const seenAuthors = new Set();
  let dynasty = null;
  let summary = null;

  if (headerHtml) {
    // 1. Extract Author: links strictly within #headerContainer
    const authorLinkPattern =
      /<a\s+[^>]*href="\/wiki\/(?:Author:|%E4%BD%9C%E8%80%85:)([^"#?]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = authorLinkPattern.exec(headerHtml)) !== null) {
      const textName = stripTags(match[2]).replace(/\s+/g, ' ').trim();
      let decodedTarget = '';
      try {
        decodedTarget = decodeURIComponent(match[1]).replace(/_/g, ' ').trim();
      } catch {
        decodedTarget = match[1];
      }
      const name = textName || decodedTarget;
      if (name && !seenAuthors.has(name)) {
        seenAuthors.add(name);
        authors.push(name);
      }
    }

    // 2. Fallback: extract "作者：XXX" plain text inside header if no Author: link exists
    const headerTables = [];
    let remaining = headerHtml;
    while (true) {
      const tbl = extractFirstBalancedElement(remaining, 'table');
      if (tbl === null) break;
      headerTables.push(tbl);
      const tblIdx = remaining.toLowerCase().indexOf('<table');
      remaining = removeElementsByTagAndMatcher(
        remaining.slice(tblIdx),
        'table',
        () => true,
      );
      break;
    }

    const firstTableText = stripTags(
      (headerTables[0] || headerHtml).replace(/<br\s*\/?>/gi, '\n'),
    );

    if (authors.length === 0) {
      const authorTextMatch = firstTableText.match(
        /(?:作者|撰者|著|編者|编者|輯者|辑者)\s*[：:]\s*([^\n\r|]+)/,
      );
      if (authorTextMatch && authorTextMatch[1]) {
        const candidate = authorTextMatch[1].replace(/\s+/g, ' ').trim();
        if (candidate && candidate.length <= 40) {
          authors.push(candidate);
        }
      }
    }

    // 3. Extract dynasty from header text or categories
    for (const d of DYNASTY_PATTERNS) {
      const dynastyRegex = new RegExp(`(?:^|[\\s　（(])${d}(?:朝|代)?(?:$|[\\s　）)])`);
      if (dynastyRegex.test(firstTableText)) {
        dynasty = d;
        break;
      }
    }

    // 4. Extract notes/description from the second header table (stripped of plainSister box)
    const afterFirstTable = removeElementsByTagAndMatcher(
      headerHtml,
      'table',
      (() => {
        let skippedFirst = false;
        return () => {
          if (!skippedFirst) {
            skippedFirst = true;
            return true;
          }
          return false;
        };
      })(),
    );
    const cleanedNoteHtml = removeElementsByTagAndMatcher(
      afterFirstTable,
      'ul',
      (tag) => /plainSister|noprint/i.test(tag),
    );
    const noteText = stripTags(cleanedNoteHtml)
      .replace(/\s+/g, ' ')
      .trim();
    if (noteText && noteText.length >= 6) {
      summary = noteText.slice(0, 400);
    }
  }

  // Fallback dynasty from categories if not found in header
  if (!dynasty && Array.isArray(categories)) {
    for (const cat of categories) {
      const cleanCat = String(cat || '').replace(/(作品|著作|文章|朝)$/, '');
      if (DYNASTY_PATTERNS.includes(cleanCat)) {
        dynasty = cleanCat;
        break;
      }
    }
  }

  return {
    authors,
    dynasty,
    summary,
  };
}

/**
 * Convert parsed MediaWiki HTML into clean, safe, structured text blocks
 * suitable for direct React text-node rendering (zero innerHTML / XSS).
 */
function extractContentBlocks(rawHtml) {
  if (!rawHtml || typeof rawHtml !== 'string') {
    return { blocks: [], plainText: '', charCount: 0, truncated: false };
  }

  let cleaned = stripWikisourceChrome(rawHtml);

  // Preserve intentional line breaks inside paragraphs/poems
  cleaned = cleaned.replace(/<br\s*\/?>/gi, '\n');

  // Normalize centered chapter title divs (<div class="center"><b>...</b></div>) into headings
  cleaned = cleaned.replace(
    /<div\b[^>]*class=["'][^"']*\bcenter\b[^"']*["'][^>]*>\s*(?:<b>|<strong>)([\s\S]*?)(?:<\/b>|<\/strong>)\s*<\/div>/gi,
    '<h2>$1</h2>',
  );

  // Normalize <div class="poem">...</div> into <pre> verse blocks before main block scan
  cleaned = cleaned.replace(
    /<div\b[^>]*class=["'][^"']*\bpoem\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi,
    (_m, inner) => `<pre>${inner}</pre>`,
  );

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

    // Skip Wikisource navigation lines (e.g. "回目录 下一回", "编辑")
    const compact = innerText.replace(/\s+/g, ' ').trim();
    if (
      compact === '编辑' ||
      compact === '編輯' ||
      CHAPTER_NAV_LINE_PATTERN.test(compact)
    ) {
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
        text: compact,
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

  // Fallback for pages where prose sits directly inside <div> or table cells
  if (blocks.length === 0) {
    const fallbackLines = stripTags(
      cleaned.replace(/<\/(div|tr|td|th|section)>/gi, '\n'),
    )
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line.length > 0 && !CHAPTER_NAV_LINE_PATTERN.test(line));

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
 * Extract ordered internal /wiki/... links from cleaned body HTML.
 */
function extractBodyWikiLinks(cleanedBodyHtml) {
  const results = [];
  const pattern =
    /<a\s+([^>]*?)href="\/wiki\/([^"#?]+)"([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = pattern.exec(cleanedBodyHtml)) !== null) {
    const attrs = `${match[1]} ${match[3]}`;
    // Skip redlinks (non-existent pages)
    if (/\bclass=["'][^"']*\bnew\b/i.test(attrs)) continue;

    let decodedTarget;
    try {
      decodedTarget = decodeURIComponent(match[2]).replace(/_/g, ' ').trim();
    } catch {
      continue;
    }

    if (!decodedTarget) continue;
    const isNonContent = NON_CONTENT_NAMESPACES.some((ns) =>
      decodedTarget.startsWith(ns),
    );
    if (isNonContent) continue;

    const label = stripTags(match[4])
      .replace(/[　\s]+/g, ' ')
      .trim();

    results.push({
      target: decodedTarget,
      label: label || decodedTarget,
    });
  }

  return results;
}

/**
 * Split a single-page book's blocks into structured chapters by heading blocks.
 */
function splitBlocksIntoInlineChapters(resolvedTitle, displayTitle, blocks) {
  const headingIndices = [];
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].type === 'heading') {
      headingIndices.push(i);
    }
  }

  // Single chapter if fewer than 2 headings (or no headings)
  if (headingIndices.length === 0) {
    const plainText = blocks.map((b) => b.text).join('\n\n');
    return {
      isMultiSection: false,
      chapters: [
        {
          id: `inline:${resolvedTitle}:1`,
          order: 1,
          title: displayTitle,
          pageTitle: resolvedTitle,
          sourceUrl: buildWikisourceUrl(resolvedTitle),
          mode: 'inline',
          charCount: plainText.replace(/\s/g, '').length,
          blockCount: blocks.length,
          blocks,
          plainText,
        },
      ],
    };
  }

  const chapters = [];
  let order = 1;

  // Lead prose before first heading
  if (headingIndices[0] > 0) {
    const introBlocks = blocks.slice(0, headingIndices[0]);
    const introText = introBlocks.map((b) => b.text).join('\n\n');
    if (introText.replace(/\s/g, '').length > 0) {
      chapters.push({
        id: `inline:${resolvedTitle}:${order}`,
        order,
        title: '导言 / 题记',
        pageTitle: resolvedTitle,
        sourceUrl: buildWikisourceUrl(resolvedTitle),
        mode: 'inline',
        charCount: introText.replace(/\s/g, '').length,
        blockCount: introBlocks.length,
        blocks: introBlocks,
        plainText: introText,
      });
      order += 1;
    }
  }

  for (let idx = 0; idx < headingIndices.length; idx += 1) {
    const start = headingIndices[idx];
    const end =
      idx + 1 < headingIndices.length ? headingIndices[idx + 1] : blocks.length;
    const sectionTitle = blocks[start].text || `第 ${order} 节`;
    const sectionBlocks = blocks.slice(start + 1, end);
    const plainText = sectionBlocks.map((b) => b.text).join('\n\n');

    chapters.push({
      id: `inline:${resolvedTitle}:${order}`,
      order,
      title: sectionTitle,
      pageTitle: resolvedTitle,
      sourceUrl: buildWikisourceUrl(resolvedTitle),
      mode: 'inline',
      charCount: plainText.replace(/\s/g, '').length,
      blockCount: sectionBlocks.length,
      blocks: sectionBlocks,
      plainText,
    });
    order += 1;
  }

  return {
    isMultiSection: chapters.length > 1,
    chapters,
  };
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
 * Validate a Wikisource title query parameter.
 */
function validateTitleParam(rawTitle, startedAt) {
  const title = (rawTitle ?? '').trim();
  if (!title) {
    return {
      error: errorResponse({
        status: 400,
        stage: 'parameter_validation',
        code: 'MISSING_TITLE',
        message: '缺少页面标题参数（title 不能为空）。',
        durationMs: Date.now() - startedAt,
      }),
    };
  }

  if (title.length > MAX_TITLE_LENGTH) {
    return {
      error: errorResponse({
        status: 400,
        stage: 'parameter_validation',
        code: 'TITLE_TOO_LONG',
        message: `页面标题过长，最多支持 ${MAX_TITLE_LENGTH} 个字符。`,
        durationMs: Date.now() - startedAt,
      }),
    };
  }

  if (INVALID_TITLE_PATTERN.test(title)) {
    return {
      error: errorResponse({
        status: 400,
        stage: 'parameter_validation',
        code: 'INVALID_TITLE',
        message: '页面标题包含非法字符。',
        durationMs: Date.now() - startedAt,
      }),
    };
  }

  return { title };
}

/**
 * Handler for GET /api/health
 */
export async function handleHealthRequest(request, runtimeLabel = 'cloudflare-pages-functions') {
  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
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
 * Fetches and cleanly parses a single Wikisource page or chapter.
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
  const validated = validateTitleParam(url.searchParams.get('title'), startedAt);
  if (validated.error) return validated.error;
  const { title } = validated;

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

  // Preserve DOM reading order for subpages
  const prefix = `${resolvedTitle}/`;
  const existingLinkSet = new Set();
  const rawLinks = Array.isArray(parsed.links) ? parsed.links : [];
  for (const link of rawLinks) {
    if (link?.ns === 0 && link?.exists === true && typeof link.title === 'string') {
      existingLinkSet.add(link.title);
    }
  }

  const cleanedBodyHtml = stripWikisourceChrome(parsed.text);
  const bodyLinks = extractBodyWikiLinks(cleanedBodyHtml);
  const seenSubpages = new Set();
  const subpages = [];

  for (const bl of bodyLinks) {
    if (
      bl.target.startsWith(prefix) &&
      existingLinkSet.has(bl.target) &&
      !seenSubpages.has(bl.target)
    ) {
      seenSubpages.add(bl.target);
      subpages.push({
        title: bl.target,
        label: bl.label || bl.target.slice(prefix.length),
        sourceUrl: buildWikisourceUrl(bl.target),
      });
    }
    if (subpages.length >= MAX_CHAPTERS) break;
  }

  for (const linkTitle of existingLinkSet) {
    if (subpages.length >= MAX_CHAPTERS) break;
    if (linkTitle.startsWith(prefix) && !seenSubpages.has(linkTitle)) {
      seenSubpages.add(linkTitle);
      subpages.push({
        title: linkTitle,
        label: linkTitle.slice(prefix.length),
        sourceUrl: buildWikisourceUrl(linkTitle),
      });
    }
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
      plainText: extracted.plainText,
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

/**
 * Handler for GET /api/wikisource/book
 * Phase 2 structured book resolver:
 * Extracts book title, authors, dynasty, revision metadata, detects single-page vs.
 * multi-page vs. edition-index structures, and outputs ordered chapters & content.
 */
export async function handleWikisourceBook(request, runtimeLabel = 'cloudflare-pages-functions') {
  const startedAt = Date.now();

  if (request.method !== 'GET') {
    return errorResponse({
      status: 405,
      stage: 'parameter_validation',
      code: 'METHOD_NOT_ALLOWED',
      message: '书籍解析接口仅支持 GET 请求。',
      durationMs: Date.now() - startedAt,
    });
  }

  const url = new URL(request.url);
  const validated = validateTitleParam(url.searchParams.get('title'), startedAt);
  if (validated.error) return validated.error;
  const { title } = validated;

  // Fetch parsed HTML + revision metadata in parallel for low latency
  const [parseRes, revRes] = await Promise.all([
    fetchWikisourceApi({
      action: 'parse',
      page: title,
      prop: 'text|tocdata|displaytitle|revid|links|categories',
      redirects: 1,
      disableeditsection: 1,
      disablelimitreport: 1,
      format: 'json',
      formatversion: 2,
      utf8: 1,
    }),
    fetchWikisourceApi({
      action: 'query',
      titles: title,
      redirects: 1,
      prop: 'revisions',
      rvprop: 'ids|timestamp|user|comment',
      format: 'json',
      formatversion: 2,
      utf8: 1,
    }),
  ]);

  if (!parseRes.ok) {
    return errorResponse({
      status: parseRes.status,
      stage: parseRes.stage,
      code: parseRes.code,
      message: parseRes.message,
      detail: parseRes.detail,
      upstreamStatus: parseRes.upstreamStatus,
      durationMs: parseRes.durationMs,
    });
  }

  if (parseRes.data?.error) {
    const mwCode = parseRes.data.error.code || 'MEDIAWIKI_API_ERROR';
    const isNotFound = mwCode === 'missingtitle' || mwCode === 'nosuchpageid';
    return errorResponse({
      status: isNotFound ? 404 : 502,
      stage: 'upstream_api_error',
      code: mwCode,
      message: isNotFound
        ? `在中文维基文库中未找到书籍页面「${title}」。`
        : '维基文库书籍解析接口返回错误。',
      detail: parseRes.data.error.info || JSON.stringify(parseRes.data.error),
      upstreamStatus: parseRes.upstreamStatus,
      durationMs: parseRes.durationMs,
    });
  }

  const parsed = parseRes.data?.parse;
  if (!parsed || typeof parsed.text !== 'string') {
    return errorResponse({
      status: 502,
      stage: 'response_parse',
      code: 'EMPTY_PARSE_RESULT',
      message: '维基文库未返回有效的书籍页面数据。',
      upstreamStatus: parseRes.upstreamStatus,
      durationMs: parseRes.durationMs,
    });
  }

  const resolvedTitle = String(parsed.title || title);
  const displayTitle = stripTags(parsed.displaytitle || resolvedTitle).trim() || resolvedTitle;
  const parentBookTitle = resolvedTitle.includes('/')
    ? resolvedTitle.split('/')[0]
    : null;

  // Categories
  const categories = (Array.isArray(parsed.categories) ? parsed.categories : [])
    .map((c) => String(c.category || '').replace(/_/g, ' ').trim())
    .filter((c) => c.length > 0 && !/^\d+%$/.test(c));

  // Header metadata (authors, dynasty, summary)
  const headerMeta = extractHeaderMetadata(parsed.text, categories);

  // Revision info (from parallel query call, graceful fallback to parse.revid)
  let revision = {
    revId: Number(parsed.revid || 0),
    timestamp: null,
    user: null,
    comment: null,
  };
  if (revRes.ok && Array.isArray(revRes.data?.query?.pages)) {
    const pageInfo = revRes.data.query.pages[0];
    const latestRev = Array.isArray(pageInfo?.revisions) ? pageInfo.revisions[0] : null;
    if (latestRev) {
      revision = {
        revId: Number(latestRev.revid || parsed.revid || 0),
        timestamp: latestRev.timestamp ? String(latestRev.timestamp) : null,
        user: latestRev.user ? String(latestRev.user) : null,
        comment: latestRev.comment ? String(latestRev.comment) : null,
      };
    }
  }

  // Build existing namespace-0 links lookup
  const existingMainLinks = new Set();
  const rawLinks = Array.isArray(parsed.links) ? parsed.links : [];
  for (const link of rawLinks) {
    if (link?.ns === 0 && link?.exists === true && typeof link.title === 'string') {
      existingMainLinks.add(link.title);
    }
  }

  // Clean body & extract ordered links
  const cleanedBodyHtml = stripWikisourceChrome(parsed.text);
  const bodyLinks = extractBodyWikiLinks(cleanedBodyHtml);
  const extracted = extractContentBlocks(parsed.text);

  // 1. Collect ordered subpage chapters (e.g. 紅樓夢/第001回, 論語/學而第一)
  const prefix = `${resolvedTitle}/`;
  const seenTargets = new Set();
  const subpageChapters = [];

  for (const link of bodyLinks) {
    if (
      link.target.startsWith(prefix) &&
      existingMainLinks.has(link.target) &&
      !seenTargets.has(link.target)
    ) {
      seenTargets.add(link.target);
      const suffix = link.target.slice(prefix.length);
      subpageChapters.push({
        id: `subpage:${link.target}`,
        order: subpageChapters.length + 1,
        title: link.label && link.label !== link.target ? link.label : suffix,
        pageTitle: link.target,
        sourceUrl: buildWikisourceUrl(link.target),
        mode: 'subpage',
        isCompilation: /全覽|全览|全文/.test(suffix),
      });
    }
    if (subpageChapters.length >= MAX_CHAPTERS) break;
  }

  // Append any existing subpages that were missed in anchor scan
  for (const linkTitle of existingMainLinks) {
    if (subpageChapters.length >= MAX_CHAPTERS) break;
    if (linkTitle.startsWith(prefix) && !seenTargets.has(linkTitle)) {
      seenTargets.add(linkTitle);
      const suffix = linkTitle.slice(prefix.length);
      subpageChapters.push({
        id: `subpage:${linkTitle}`,
        order: subpageChapters.length + 1,
        title: suffix,
        pageTitle: linkTitle,
        sourceUrl: buildWikisourceUrl(linkTitle),
        mode: 'subpage',
        isCompilation: /全覽|全览|全文/.test(suffix),
      });
    }
  }

  // 2. Detect edition/disambiguation index pages (e.g. 史記 版本页)
  const isEditionCategory = categories.some((c) =>
    /版本页|版本頁|消歧义|消歧義|版本消歧/.test(c),
  );
  const isEditionTitle = /的版本$/.test(displayTitle);
  const editions = [];
  if (subpageChapters.length === 0 && (isEditionCategory || isEditionTitle)) {
    const seenEditions = new Set();
    for (const link of bodyLinks) {
      if (
        existingMainLinks.has(link.target) &&
        link.target !== resolvedTitle &&
        !seenEditions.has(link.target)
      ) {
        seenEditions.add(link.target);
        editions.push({
          title: link.target,
          label: link.label || link.target,
          sourceUrl: buildWikisourceUrl(link.target),
        });
      }
      if (editions.length >= 60) break;
    }
  }

  // 3. Determine structure type and final chapters array
  let structureType = 'single_page';
  let chapters = [];

  if (subpageChapters.length > 0) {
    structureType = 'multi_page';
    chapters = subpageChapters;
  } else if (editions.length > 0) {
    structureType = 'edition_index';
    chapters = [];
  } else {
    const inlineResult = splitBlocksIntoInlineChapters(
      resolvedTitle,
      displayTitle,
      extracted.blocks,
    );
    structureType = inlineResult.isMultiSection
      ? 'single_page_sections'
      : 'single_page';
    chapters = inlineResult.chapters;
  }

  const authors = headerMeta.authors;
  const authorText = authors.length > 0 ? authors.join('、') : '未注明作者';

  return jsonResponse({
    ok: true,
    book: {
      id: `zh-wikisource:${Number(parsed.pageid || 0) || resolvedTitle}`,
      sourceId: 'zh-wikisource',
      sourceName: '中文维基文库',
      pageId: Number(parsed.pageid || 0),
      requestedTitle: title,
      title: resolvedTitle,
      displayTitle,
      parentBookTitle,
      authors,
      authorText,
      dynasty: headerMeta.dynasty,
      summary: headerMeta.summary,
      categories,
      structureType,
      sourceUrl: buildWikisourceUrl(resolvedTitle),
      redirects: Array.isArray(parsed.redirects)
        ? parsed.redirects.map((r) => ({
            from: String(r.from || ''),
            to: String(r.to || ''),
          }))
        : [],
      revision,
      license: '公有领域 / CC BY-SA 4.0（具体版权声明以中文维基文库原页为准）',
      overviewBlocks: structureType === 'multi_page' || structureType === 'edition_index'
        ? extracted.blocks.slice(0, 40)
        : [],
      editions,
      chapterCount: chapters.length,
      chapters,
    },
    meta: {
      runtime: runtimeLabel,
      upstream: WIKISOURCE_API_URL,
      upstreamStatus: parseRes.upstreamStatus,
      durationMs: Date.now() - startedAt,
      upstreamDurationMs: Math.max(parseRes.durationMs, revRes.durationMs || 0),
      responseBytes: (parseRes.bytes || 0) + (revRes.bytes || 0),
      timestamp: new Date().toISOString(),
    },
  });
}
