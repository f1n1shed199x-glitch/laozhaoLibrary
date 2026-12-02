import type { LocalBookRecord } from '../library/types';
import type { NlcCatalogItem } from '../types/nlc';
import type { OpenLibrarySearchItem } from '../types/openLibrary';
import type { WikisourceSearchResult } from '../types/wikisource';
import { searchNlcCatalog } from './nlcClient';
import { searchOpenLibrary } from './openLibraryClient';
import { searchWebWide, type WebSearchResultItem } from './readerToolsClient';
import { searchWikisource } from './wikisourceClient';

export type UnifiedReadableSourceId =
  | 'local'
  | 'wikisource'
  | 'nlc-guji'
  | 'nlc-minguo'
  | 'openlibrary'
  | 'web';

export type UnifiedReadingMode =
  | 'local_offline'
  | 'in_app_fulltext'
  | 'official_online_read'
  | 'open_public_ebook'
  | 'web_discovery';

export interface UnifiedReadableItem {
  id: string;
  sourceId: UnifiedReadableSourceId;
  sourceLabel: string;
  readingMode: UnifiedReadingMode;
  readingModeLabel: string;
  title: string;
  authorDisplay: string | null;
  metaLine: string | null;
  snippet: string | null;
  localBook?: LocalBookRecord;
  wikisourceItem?: WikisourceSearchResult;
  nlcItem?: NlcCatalogItem;
  openLibraryItem?: OpenLibrarySearchItem;
  webItem?: WebSearchResultItem;
}

export interface UnifiedSourceStatus {
  sourceId: UnifiedReadableSourceId;
  label: string;
  ok: boolean;
  count: number;
  durationMs: number;
  errorMessage: string | null;
}

export interface UnifiedReadableSearchResult {
  query: string;
  items: UnifiedReadableItem[];
  sourceStatuses: UnifiedSourceStatus[];
  totalDurationMs: number;
  timestamp: string;
}

const NOISE_LEGAL_PATTERN =
  /(?:人民法院|民事判决书|刑事判决书|行政判决书|民事裁定书|裁定书|决定书|行政处罚|检察院|最高人民法院|侵犯人权报告|人权纪录)/;

// Common Traditional -> Simplified folding table for book title matching
const T2S_PAIRS = [
  '紅红', '樓楼', '夢梦', '論论', '語语', '記记', '資资', '鑑鉴', '國国', '義义',
  '滸浒', '傳传', '遊游', '戲戏', '飢饥', '餓饿', '體体', '書书', '經经', '詩诗',
  '詞词', '錄录', '選选', '註注', '釋释', '評评', '點点', '補补', '遺遗', '續续',
  '編编', '漢汉', '戰战', '策策', '聊聊', '齋斋', '誌志', '異异', '莊庄', '辭辞',
  '說说', '學学', '歷历', '實实', '廣广', '東东', '華华', '圖图', '館馆', '雜杂',
  '集集', '卷卷', '類类', '總总', '紀纪', '傳传', '歷历', '藝艺', '術术', '風风',
  '雲云', '龍龙', '鳳凤', '鳥鸟', '馬马', '魚鱼', '長长', '門门', '問问', '聞闻',
  '見见', '觀观', '開开', '關关', '時时', '無无', '為为', '與与', '從从', '來来',
  '後后', '發发', '萬万', '億亿', '歲岁', '歸归', '飛飞', '鐵铁', '銀银', '劍剑',
  '俠侠', '愛爱', '戀恋', '謎谜', '鏡镜', '畫画', '樂乐', '聲声', '響响', '靈灵',
  '魂魂', '魔魔', '獵猎', '殺杀', '滅灭', '絕绝', '終终', '獨独', '孤孤', '雙双',
  '齊齐', '變变', '亂乱', '奪夺', '戰战', '勝胜', '敗败', '險险', '驚惊', '奇奇',
];

const T2S_MAP = new Map<string, string>();
for (const pair of T2S_PAIRS) {
  const chars = Array.from(pair);
  if (chars.length === 2 && chars[0] !== chars[1]) {
    T2S_MAP.set(chars[0], chars[1]);
  }
}

function foldForMatch(raw: string): string {
  const lowered = raw
    .toLowerCase()
    .replace(/[《》〈〉「」『』""''（）()【】[\]·•:：,，.。!！?？\-—_\s　/]/g, '');
  let out = '';
  for (const ch of lowered) {
    out += T2S_MAP.get(ch) ?? ch;
  }
  return out;
}

function isIrrelevantLegalDoc(title: string, query: string): boolean {
  return NOISE_LEGAL_PATTERN.test(title) && !NOISE_LEGAL_PATTERN.test(query);
}

/**
 * Computes relevance score (0 = irrelevant, discard; higher = stronger match).
 * Prevents loose single-character matches (e.g. NLC matching "遊"/"戲" for "饥饿游戏")
 * and prevents unrelated court rulings or web spam from appearing.
 */
function scoreItemRelevance(params: {
  query: string;
  title: string;
  author?: string | null;
  snippet?: string | null;
  sourceId: UnifiedReadableSourceId;
}): number {
  const { query, title, author, snippet, sourceId } = params;
  const cleanQuery = query.trim();
  const normQuery = foldForMatch(cleanQuery);
  if (!normQuery) return 0;

  if (sourceId === 'wikisource' && isIrrelevantLegalDoc(title, cleanQuery)) {
    return 0;
  }

  const normTitle = foldForMatch(title);
  const normAuthor = foldForMatch(author || '');
  const normSnippet = foldForMatch(snippet || '');

  // Exact or substring match in title
  if (normTitle === normQuery) return 100;
  if (normTitle.includes(normQuery)) return 88;

  // Author match
  if (normAuthor && normAuthor.includes(normQuery)) return 74;

  // Space-separated multi-word query (e.g., "Pride and Prejudice", "hunger games")
  const tokens = cleanQuery
    .toLowerCase()
    .split(/[\s　]+/)
    .map((t) => foldForMatch(t))
    .filter((t) => t.length >= 2);

  if (tokens.length >= 2) {
    const titleHits = tokens.filter((t) => normTitle.includes(t)).length;
    if (titleHits === tokens.length) return 84;
    if (titleHits >= Math.ceil(tokens.length * 0.7)) return 58;
    const authorHits = tokens.filter((t) => normAuthor.includes(t)).length;
    if (authorHits === tokens.length) return 70;
    if (sourceId === 'web') {
      const combined = `${normTitle} ${normSnippet}`;
      const combinedHits = tokens.filter((t) => combined.includes(t)).length;
      if (combinedHits === tokens.length) return 60;
    }
    return 0;
  }

  // For Wikisource intitle results, MediaWiki already handled S2T conversion on title;
  // allow if not a legal document and either title or snippet matches well.
  if (sourceId === 'wikisource') {
    if (normSnippet.includes(normQuery)) return 64;
    // Allow MediaWiki intitle hits whose Traditional chars weren't in T2S_MAP
    // as long as query length is reasonable and title isn't huge noise
    if (normTitle.length > 0 && normTitle.length <= 40) return 56;
    return 0;
  }

  // For Web search: require exact folded phrase in snippet OR strong char overlap in title
  if (sourceId === 'web') {
    if (normSnippet.includes(normQuery)) return 64;
    if (normQuery.length >= 3) {
      const qChars = Array.from(new Set(Array.from(normQuery)));
      const hits = qChars.filter((c) => normTitle.includes(c)).length;
      if (hits / qChars.length >= 0.75) return 52;
    }
    return 0;
  }

  // For NLC & Open Library: strictly reject single-character or accidental partial hits
  return 0;
}

function getSourcePriorityBonus(sourceId: UnifiedReadableSourceId): number {
  switch (sourceId) {
    case 'local':
      return 18;
    case 'wikisource':
      return 12;
    case 'openlibrary':
      return 8;
    case 'nlc-guji':
    case 'nlc-minguo':
      return 6;
    case 'web':
      return 4;
  }
}

/**
 * One-click cross-platform search for books with readable full text & full-web discovery,
 * strictly filtered and ranked by title/author relevance.
 */
export async function searchAllReadableBooks(
  rawQuery: string,
  localBooks: LocalBookRecord[],
  signal?: AbortSignal,
): Promise<UnifiedReadableSearchResult> {
  const query = rawQuery.trim();
  const startedAt = performance.now();

  const scoredItems: Array<{ item: UnifiedReadableItem; score: number }> = [];

  // 1. Local readable books (instant)
  const localStart = performance.now();
  let localCount = 0;
  for (const book of localBooks) {
    if (book.loadedChapterCount <= 0) continue;
    const rel = scoreItemRelevance({
      query,
      title: book.title,
      author: book.author,
      snippet: book.summary,
      sourceId: 'local',
    });
    if (rel <= 0) continue;
    localCount += 1;
    scoredItems.push({
      score: rel + getSourcePriorityBonus('local'),
      item: {
        id: `local:${book.id}`,
        sourceId: 'local',
        sourceLabel: '我的本地书架',
        readingMode: 'local_offline',
        readingModeLabel: '本机离线直读',
        title: book.title,
        authorDisplay: book.author,
        metaLine: `${book.loadedChapterCount}/${book.chapterCount} 章已存 · ${book.totalChars.toLocaleString('zh-CN')} 字`,
        snippet: book.summary,
        localBook: book,
      },
    });
    if (localCount >= 6) break;
  }

  const localStatus: UnifiedSourceStatus = {
    sourceId: 'local',
    label: '本地书架',
    ok: true,
    count: localCount,
    durationMs: Math.round(performance.now() - localStart),
    errorMessage: null,
  };

  // 2. Parallel remote readable-source + full-web queries (partial failure tolerant)
  // Use `intitle:` on Chinese Wikisource so full-text court rulings never pollute book searches
  const wsQuery = query.includes(':') ? query : `intitle:${query}`;
  const webStart = performance.now();
  const [wsOutcome, gujiOutcome, minguoOutcome, olOutcome, webOutcome] =
    await Promise.allSettled([
      searchWikisource(wsQuery, { limit: 10, offset: 0, signal }),
      searchNlcCatalog(query, { channel: 'guji', page: 1, signal }),
      searchNlcCatalog(query, { channel: 'minguo', page: 1, signal }),
      searchOpenLibrary(query, {
        mode: 'keyword',
        lang: 'all',
        page: 1,
        limit: 16,
        signal,
      }),
      searchWebWide(query, { limit: 10, signal }),
    ]);

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const statuses: UnifiedSourceStatus[] = [localStatus];

  // Process Wikisource (title-matched public domain books, court rulings excluded)
  if (wsOutcome.status === 'fulfilled') {
    const res = wsOutcome.value;
    let count = 0;
    for (const item of res.results) {
      const rel = scoreItemRelevance({
        query,
        title: item.title,
        snippet: item.snippet,
        sourceId: 'wikisource',
      });
      if (rel <= 0) continue;
      count += 1;
      scoredItems.push({
        score: rel + getSourcePriorityBonus('wikisource'),
        item: {
          id: `ws:${item.pageId}`,
          sourceId: 'wikisource',
          sourceLabel: '中文维基文库',
          readingMode: 'in_app_fulltext',
          readingModeLabel: '站内直接阅读正文',
          title: item.title,
          authorDisplay: null,
          metaLine:
            item.isSubpage && item.bookTitle
              ? `所属典籍：《${item.bookTitle}》 · 约 ${item.wordCount.toLocaleString('zh-CN')} 字`
              : `公开域全本/目录 · 约 ${item.wordCount.toLocaleString('zh-CN')} 字`,
          snippet: item.snippet || null,
          wikisourceItem: item,
        },
      });
    }
    statuses.push({
      sourceId: 'wikisource',
      label: '维基文库',
      ok: true,
      count,
      durationMs: res.clientDurationMs,
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'wikisource',
      label: '维基文库',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        wsOutcome.reason instanceof Error
          ? wsOutcome.reason.message
          : '检索失败',
    });
  }

  // Process NLC 中华古籍资源库 (strictly relevance-filtered)
  if (gujiOutcome.status === 'fulfilled') {
    const res = gujiOutcome.value;
    const readable = res.results.filter((r) => r.accessType !== 'auth_required');
    let count = 0;
    for (const item of readable) {
      const rel = scoreItemRelevance({
        query,
        title: item.title,
        author: item.authorDisplay,
        sourceId: 'nlc-guji',
      });
      if (rel <= 0) continue;
      count += 1;
      scoredItems.push({
        score: rel + getSourcePriorityBonus('nlc-guji'),
        item: {
          id: `nlc-guji:${item.id}`,
          sourceId: 'nlc-guji',
          sourceLabel: '国家图书馆 · 中华古籍资源库',
          readingMode: 'official_online_read',
          readingModeLabel: '国图官方免费在线阅览',
          title: item.title,
          authorDisplay: item.authorDisplay,
          metaLine:
            [item.publisher, item.publicationDate, item.holdings]
              .filter(Boolean)
              .join(' · ') || '国家图书馆数字化古籍影像',
          snippet: null,
          nlcItem: item,
        },
      });
      if (count >= 8) break;
    }
    statuses.push({
      sourceId: 'nlc-guji',
      label: '国图古籍',
      ok: true,
      count,
      durationMs: res.clientDurationMs,
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'nlc-guji',
      label: '国图古籍',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        gujiOutcome.reason instanceof Error
          ? gujiOutcome.reason.message
          : '检索失败',
    });
  }

  // Process NLC 民国图书 (strictly relevance-filtered)
  if (minguoOutcome.status === 'fulfilled') {
    const res = minguoOutcome.value;
    const readable = res.results.filter((r) => r.accessType !== 'auth_required');
    let count = 0;
    for (const item of readable) {
      const rel = scoreItemRelevance({
        query,
        title: item.title,
        author: item.authorDisplay,
        sourceId: 'nlc-minguo',
      });
      if (rel <= 0) continue;
      count += 1;
      scoredItems.push({
        score: rel + getSourcePriorityBonus('nlc-minguo'),
        item: {
          id: `nlc-minguo:${item.id}`,
          sourceId: 'nlc-minguo',
          sourceLabel: '国家图书馆 · 民国图书',
          readingMode: 'official_online_read',
          readingModeLabel: '国图官方在线阅览',
          title: item.title,
          authorDisplay: item.authorDisplay,
          metaLine:
            [item.publisher, item.publicationDate]
              .filter(Boolean)
              .join(' · ') || '国家图书馆民国数字化文献',
          snippet: null,
          nlcItem: item,
        },
      });
      if (count >= 6) break;
    }
    statuses.push({
      sourceId: 'nlc-minguo',
      label: '国图民国图书',
      ok: true,
      count,
      durationMs: res.clientDurationMs,
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'nlc-minguo',
      label: '国图民国图书',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        minguoOutcome.reason instanceof Error
          ? minguoOutcome.reason.message
          : '检索失败',
    });
  }

  // Process Open Library (public-domain full text + relevance-filtered)
  if (olOutcome.status === 'fulfilled') {
    const res = olOutcome.value;
    const publicOnly = res.results.filter(
      (r) => r.accessType === 'public_downloadable',
    );
    let count = 0;
    for (const item of publicOnly) {
      const rel = scoreItemRelevance({
        query,
        title: item.title,
        author: item.authorDisplay,
        sourceId: 'openlibrary',
      });
      if (rel <= 0) continue;
      count += 1;
      scoredItems.push({
        score: rel + getSourcePriorityBonus('openlibrary'),
        item: {
          id: `ol:${item.workId}`,
          sourceId: 'openlibrary',
          sourceLabel: 'Open Library · 公开域全本',
          readingMode: 'open_public_ebook',
          readingModeLabel: '公开域免费阅读 / 下载',
          title: item.title,
          authorDisplay: item.authorDisplay,
          metaLine:
            [
              item.publisherDisplay,
              item.firstPublishYear,
              item.primaryIsbn ? `ISBN ${item.primaryIsbn}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'Internet Archive 开放全本',
          snippet:
            item.subjects.length > 0
              ? item.subjects.slice(0, 4).join(' · ')
              : null,
          openLibraryItem: item,
        },
      });
      if (count >= 8) break;
    }
    statuses.push({
      sourceId: 'openlibrary',
      label: 'Open Library',
      ok: true,
      count,
      durationMs: res.clientDurationMs,
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'openlibrary',
      label: 'Open Library',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        olOutcome.reason instanceof Error
          ? olOutcome.reason.message
          : '检索失败',
    });
  }

  // Process Full-Web Search results (relevance-filtered to drop unrelated web spam)
  if (webOutcome.status === 'fulfilled') {
    const webList = webOutcome.value;
    let count = 0;
    for (const item of webList) {
      const rel = scoreItemRelevance({
        query,
        title: item.title,
        snippet: item.snippet,
        sourceId: 'web',
      });
      if (rel <= 0) continue;
      count += 1;
      scoredItems.push({
        score: rel + getSourcePriorityBonus('web'),
        item: {
          id: `web:${item.id}`,
          sourceId: 'web',
          sourceLabel: item.hostname || '全网网页',
          readingMode: 'web_discovery',
          readingModeLabel: '全网直达阅读',
          title: item.title,
          authorDisplay: null,
          metaLine: item.hostname,
          snippet: item.snippet || null,
          webItem: item,
        },
      });
    }
    statuses.push({
      sourceId: 'web',
      label: '全网检索',
      ok: true,
      count,
      durationMs: Math.round(performance.now() - webStart),
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'web',
      label: '全网检索',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        webOutcome.reason instanceof Error
          ? webOutcome.reason.message
          : '检索失败',
    });
  }

  // Sort strictly by relevance score descending
  scoredItems.sort((a, b) => b.score - a.score);

  return {
    query,
    items: scoredItems.map((entry) => entry.item),
    sourceStatuses: statuses,
    totalDurationMs: Math.round(performance.now() - startedAt),
    timestamp: new Date().toISOString(),
  };
}
