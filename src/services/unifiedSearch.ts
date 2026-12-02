import type { LocalBookRecord } from '../library/types';
import type { NlcCatalogItem } from '../types/nlc';
import type { OpenLibrarySearchItem } from '../types/openLibrary';
import type { WikisourceSearchResult } from '../types/wikisource';
import { searchNlcCatalog } from './nlcClient';
import { searchOpenLibrary } from './openLibraryClient';
import { searchWikisource } from './wikisourceClient';

export type UnifiedReadableSourceId =
  | 'local'
  | 'wikisource'
  | 'nlc-guji'
  | 'nlc-minguo'
  | 'openlibrary';

export type UnifiedReadingMode =
  | 'local_offline'
  | 'in_app_fulltext'
  | 'official_online_read'
  | 'open_public_ebook';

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

/**
 * One-click cross-platform search for books with readable full text:
 * 1. Local IndexedDB books with saved readable chapters (`loadedChapterCount > 0`)
 * 2. Chinese Wikisource (in-app readable public-domain full text & chapters)
 * 3. National Library of China (中华古籍资源库 + 民国图书: free official online reading)
 * 4. Open Library (strictly filtered to `public_downloadable` open full-text books only)
 *
 * Metadata-only / copyright-locked items (`auth_required`) are automatically excluded.
 */
export async function searchAllReadableBooks(
  rawQuery: string,
  localBooks: LocalBookRecord[],
  signal?: AbortSignal,
): Promise<UnifiedReadableSearchResult> {
  const query = rawQuery.trim();
  const startedAt = performance.now();
  const lowerQuery = query.toLowerCase();

  // 1. Local readable books (instant)
  const localStart = performance.now();
  const matchedLocal: UnifiedReadableItem[] = localBooks
    .filter((b) => {
      if (b.loadedChapterCount <= 0) return false;
      return (
        b.title.toLowerCase().includes(lowerQuery) ||
        b.author.toLowerCase().includes(lowerQuery) ||
        (b.summary || '').toLowerCase().includes(lowerQuery)
      );
    })
    .slice(0, 6)
    .map((book) => ({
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
    }));

  const localStatus: UnifiedSourceStatus = {
    sourceId: 'local',
    label: '本地书架',
    ok: true,
    count: matchedLocal.length,
    durationMs: Math.round(performance.now() - localStart),
    errorMessage: null,
  };

  // 2. Parallel remote readable-source queries (partial failure tolerant)
  const [wsOutcome, gujiOutcome, minguoOutcome, olOutcome] =
    await Promise.allSettled([
      searchWikisource(query, { limit: 10, offset: 0, signal }),
      searchNlcCatalog(query, { channel: 'guji', page: 1, signal }),
      searchNlcCatalog(query, { channel: 'minguo', page: 1, signal }),
      searchOpenLibrary(query, {
        mode: 'keyword',
        lang: 'all',
        page: 1,
        limit: 16,
        signal,
      }),
    ]);

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const statuses: UnifiedSourceStatus[] = [localStatus];
  const wikisourceItems: UnifiedReadableItem[] = [];
  const nlcGujiItems: UnifiedReadableItem[] = [];
  const nlcMinguoItems: UnifiedReadableItem[] = [];
  const openLibraryItems: UnifiedReadableItem[] = [];

  // Process Wikisource (all public domain, readable in-app)
  if (wsOutcome.status === 'fulfilled') {
    const res = wsOutcome.value;
    for (const item of res.results) {
      wikisourceItems.push({
        id: `ws:${item.pageId}`,
        sourceId: 'wikisource',
        sourceLabel: '中文维基文库',
        readingMode: 'in_app_fulltext',
        readingModeLabel: '站内直接阅读正文',
        title: item.title,
        authorDisplay: null,
        metaLine: item.isSubpage && item.bookTitle
          ? `所属典籍：《${item.bookTitle}》 · 约 ${item.wordCount.toLocaleString('zh-CN')} 字`
          : `公开域全本/目录 · 约 ${item.wordCount.toLocaleString('zh-CN')} 字`,
        snippet: item.snippet || null,
        wikisourceItem: item,
      });
    }
    statuses.push({
      sourceId: 'wikisource',
      label: '维基文库（站内直读）',
      ok: true,
      count: wikisourceItems.length,
      durationMs: res.clientDurationMs,
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'wikisource',
      label: '维基文库（站内直读）',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        wsOutcome.reason instanceof Error
          ? wsOutcome.reason.message
          : '检索失败',
    });
  }

  // Process NLC 中华古籍资源库 (free online digitized ancient books)
  if (gujiOutcome.status === 'fulfilled') {
    const res = gujiOutcome.value;
    const readable = res.results.filter((r) => r.accessType !== 'auth_required');
    for (const item of readable.slice(0, 8)) {
      nlcGujiItems.push({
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
      });
    }
    statuses.push({
      sourceId: 'nlc-guji',
      label: '国图古籍（免费在线读）',
      ok: true,
      count: nlcGujiItems.length,
      durationMs: res.clientDurationMs,
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'nlc-guji',
      label: '国图古籍（免费在线读）',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        gujiOutcome.reason instanceof Error
          ? gujiOutcome.reason.message
          : '检索失败',
    });
  }

  // Process NLC 民国图书 (online readable Republican-era digitized books)
  if (minguoOutcome.status === 'fulfilled') {
    const res = minguoOutcome.value;
    const readable = res.results.filter((r) => r.accessType !== 'auth_required');
    for (const item of readable.slice(0, 6)) {
      nlcMinguoItems.push({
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
      });
    }
    statuses.push({
      sourceId: 'nlc-minguo',
      label: '国图民国图书（在线读）',
      ok: true,
      count: nlcMinguoItems.length,
      durationMs: res.clientDurationMs,
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'nlc-minguo',
      label: '国图民国图书（在线读）',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        minguoOutcome.reason instanceof Error
          ? minguoOutcome.reason.message
          : '检索失败',
    });
  }

  // Process Open Library (STRICTLY public-domain / open full-text books ONLY!)
  if (olOutcome.status === 'fulfilled') {
    const res = olOutcome.value;
    const publicOnly = res.results.filter(
      (r) => r.accessType === 'public_downloadable',
    );
    for (const item of publicOnly.slice(0, 8)) {
      openLibraryItems.push({
        id: `ol:${item.workId}`,
        sourceId: 'openlibrary',
        sourceLabel: 'Open Library · 公开域全本',
        readingMode: 'open_public_ebook',
        readingModeLabel: '公开域免费阅读 / 下载',
        title: item.title,
        authorDisplay: item.authorDisplay,
        metaLine: [
          item.publisherDisplay,
          item.firstPublishYear,
          item.primaryIsbn ? `ISBN ${item.primaryIsbn}` : null,
        ]
          .filter(Boolean)
          .join(' · ') || 'Internet Archive 开放全本',
        snippet: item.subjects.length > 0 ? item.subjects.slice(0, 4).join(' · ') : null,
        openLibraryItem: item,
      });
    }
    statuses.push({
      sourceId: 'openlibrary',
      label: 'Open Library（公开域全本）',
      ok: true,
      count: openLibraryItems.length,
      durationMs: res.clientDurationMs,
      errorMessage: null,
    });
  } else {
    statuses.push({
      sourceId: 'openlibrary',
      label: 'Open Library（公开域全本）',
      ok: false,
      count: 0,
      durationMs: 0,
      errorMessage:
        olOutcome.reason instanceof Error
          ? olOutcome.reason.message
          : '检索失败',
    });
  }

  // Priority order: Local offline -> Wikisource in-app full text -> Open Library public full text -> NLC free online reading
  const items: UnifiedReadableItem[] = [
    ...matchedLocal,
    ...wikisourceItems,
    ...openLibraryItems,
    ...nlcGujiItems,
    ...nlcMinguoItems,
  ];

  return {
    query,
    items,
    sourceStatuses: statuses,
    totalDurationMs: Math.round(performance.now() - startedAt),
    timestamp: new Date().toISOString(),
  };
}
