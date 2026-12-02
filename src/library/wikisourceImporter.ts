import {
  generateLocalBookId,
  makeChapterRecordId,
} from '../storage/libraryDb';
import type {
  LoadedChapterContent,
  StructuredBook,
} from '../types/wikisource';
import type {
  LocalBookRecord,
  LocalChapterRecord,
  SaveBookPackageInput,
} from './types';

/**
 * Infer a reasonable initial category from Chinese Wikisource categories & dynasty.
 */
export function inferCategoryFromWikisource(book: StructuredBook): string {
  const joined = `${book.title} ${book.categories.join(' ')} ${book.summary || ''}`;
  if (/史|傳|纪|紀|春秋|左傳|資治通鑑|二十四史/.test(joined)) return '史学典籍';
  if (/詩|诗|詞|词|曲|賦|赋|樂府|乐府/.test(joined)) return '诗词歌赋';
  if (/論語|论语|孟子|老子|莊子|庄子|四書|五經|經|哲学|哲學|佛|道/.test(joined)) {
    return '哲学思想';
  }
  if (/考證|考证|評論|评论|論文|论文|批評|批评/.test(joined)) return '学术研究';
  if (book.dynasty && !/民國|民国|現代|现代/.test(book.dynasty)) {
    return '古典文学';
  }
  if (/民國|民国|現代|现代/.test(joined)) return '现代文学';
  return '古典文学';
}

export function buildWikisourceSavePackage(params: {
  book: StructuredBook;
  loadedChapters: Record<string, LoadedChapterContent>;
  category: string;
  existingBookId?: string | null;
  existingImportedAt?: string | null;
  cover?: { blob: Blob; mimeType: string } | null;
}): SaveBookPackageInput {
  const {
    book,
    loadedChapters,
    category,
    existingBookId,
    existingImportedAt,
    cover,
  } = params;

  const bookId = existingBookId || generateLocalBookId('ws');
  const now = new Date().toISOString();

  const chapterRecords: LocalChapterRecord[] = book.chapters.map((ch) => {
    const loaded = loadedChapters[ch.id];
    const inlineBlocks = ch.mode === 'inline' && Array.isArray(ch.blocks) ? ch.blocks : null;

    if (loaded) {
      return {
        id: makeChapterRecordId(bookId, ch.order),
        bookId,
        order: ch.order,
        title: ch.title,
        pageTitle: ch.pageTitle,
        sourceUrl: loaded.sourceUrl || ch.sourceUrl,
        loaded: true,
        charCount: loaded.charCount,
        blockCount: loaded.blockCount,
        blocks: loaded.blocks,
        plainText: loaded.plainText,
        updatedAt: loaded.fetchedAt || now,
      };
    }

    if (inlineBlocks) {
      const plainText = ch.plainText ?? inlineBlocks.map((b) => b.text).join('\n\n');
      return {
        id: makeChapterRecordId(bookId, ch.order),
        bookId,
        order: ch.order,
        title: ch.title,
        pageTitle: ch.pageTitle,
        sourceUrl: ch.sourceUrl,
        loaded: true,
        charCount: ch.charCount ?? plainText.replace(/\s/g, '').length,
        blockCount: inlineBlocks.length,
        blocks: inlineBlocks,
        plainText,
        updatedAt: now,
      };
    }

    return {
      id: makeChapterRecordId(bookId, ch.order),
      bookId,
      order: ch.order,
      title: ch.title,
      pageTitle: ch.pageTitle,
      sourceUrl: ch.sourceUrl,
      loaded: false,
      charCount: 0,
      blockCount: 0,
      blocks: [],
      plainText: '',
      updatedAt: now,
    };
  });

  const loadedChapterCount = chapterRecords.filter((c) => c.loaded).length;
  const totalChars = chapterRecords.reduce((sum, c) => sum + c.charCount, 0);

  const localBook: LocalBookRecord = {
    id: bookId,
    title: book.displayTitle || book.title,
    author: book.authorText,
    authors: book.authors,
    category: category.trim() || '未分类',
    format: 'wikisource',
    sourceKind: 'wikisource',
    sourceName: book.sourceName,
    sourceUrl: book.sourceUrl,
    sourceBookId: book.id,
    revisionId: book.revision.revId || null,
    revisionTimestamp: book.revision.timestamp,
    license: book.license,
    dynasty: book.dynasty,
    summary: book.summary,
    chapterCount: chapterRecords.length,
    loadedChapterCount,
    totalChars,
    hasCover: Boolean(cover),
    hasOriginalFile: false,
    originalFileName: null,
    originalFileSize: null,
    importedAt: existingImportedAt || now,
    updatedAt: now,
  };

  return {
    book: localBook,
    chapters: chapterRecords,
    cover: cover ?? null,
    originalFile: null,
  };
}
