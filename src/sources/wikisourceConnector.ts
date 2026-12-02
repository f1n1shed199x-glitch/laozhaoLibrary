import {
  fetchWikisourceBook,
  fetchWikisourcePage,
  searchWikisource,
} from '../services/wikisourceClient';
import type { LoadedChapterContent, StructuredChapter } from '../types/wikisource';
import type { BookSourceConnector } from './types';

export const wikisourceConnector: BookSourceConnector = {
  id: 'zh-wikisource',
  name: '中文维基文库',
  shortName: '维基文库',
  domain: 'zh.wikisource.org',
  description:
    '通过 Cloudflare Pages Functions 代理中文维基文库公开 MediaWiki API，支持书目搜索、多页章节整理与公开正文抓取。',
  capabilities: {
    search: true,
    bookDetail: true,
    chapterContent: true,
    pagination: true,
    accessPolicy: 'public_downloadable',
  },

  async search(query, options) {
    return searchWikisource(query, options);
  },

  async getBookDetail(bookTitle, signal) {
    return fetchWikisourceBook(bookTitle, signal);
  },

  async getChapterContent(
    chapter: StructuredChapter,
    signal?: AbortSignal,
  ): Promise<LoadedChapterContent> {
    // Inline single-page chapters already contain extracted text blocks
    if (chapter.mode === 'inline' && Array.isArray(chapter.blocks)) {
      const plainText =
        chapter.plainText ?? chapter.blocks.map((b) => b.text).join('\n\n');
      return {
        chapterId: chapter.id,
        pageTitle: chapter.pageTitle,
        title: chapter.title,
        sourceUrl: chapter.sourceUrl,
        revId: 0,
        charCount: chapter.charCount ?? plainText.replace(/\s/g, '').length,
        blockCount: chapter.blocks.length,
        truncated: false,
        blocks: chapter.blocks,
        plainText,
        fetchedAt: new Date().toISOString(),
        clientDurationMs: 0,
        upstreamDurationMs: 0,
      };
    }

    const res = await fetchWikisourcePage(chapter.pageTitle, signal);
    const plainText =
      res.page.plainText ?? res.page.blocks.map((b) => b.text).join('\n\n');

    return {
      chapterId: chapter.id,
      pageTitle: res.page.title,
      title: chapter.title,
      sourceUrl: res.page.sourceUrl,
      revId: res.page.revId,
      charCount: res.page.charCount,
      blockCount: res.page.blockCount,
      truncated: res.page.truncated,
      blocks: res.page.blocks,
      plainText,
      fetchedAt: res.meta.timestamp,
      clientDurationMs: res.clientDurationMs,
      upstreamDurationMs: res.meta.upstreamDurationMs,
    };
  },
};
