import { isSafeHttpUrl } from '../services/webClipperClient';
import {
  generateLocalBookId,
  saveBookPackage,
  updateBookMetadata,
} from '../storage/libraryDb';
import type { WebClipperDraft } from '../types/webClipper';
import type { LocalBookRecord } from './types';

export interface DuplicateMatch {
  book: LocalBookRecord;
  reason: 'isbn' | 'url' | 'title';
  reasonLabel: string;
}

function normalizeIsbnDigits(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return String(raw)
    .split(/[/,，·\s]+/)
    .map((part) => part.toUpperCase().replace(/[^0-9X]/g, ''))
    .filter((d) => d.length === 10 || d.length === 13);
}

function normalizeComparableTitle(title: string | null | undefined): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[\s《》「」『』()（）[\]【】:：,，.。·\-—_]/g, '')
    .trim();
}

function normalizeComparableUrl(url: string | null | undefined): string {
  if (!url) return '';
  try {
    const u = new URL(url.trim());
    u.hash = '';
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.hostname.toLowerCase()}${pathname}${u.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * Detect potential duplicates on the user's local IndexedDB bookshelf
 * by ISBN, normalized source URL, or normalized title.
 */
export function findDuplicateBooks(
  draft: Pick<WebClipperDraft, 'title' | 'isbn' | 'sourceUrl'>,
  existingBooks: LocalBookRecord[],
): DuplicateMatch[] {
  const draftIsbns = new Set(normalizeIsbnDigits(draft.isbn));
  const draftUrl = normalizeComparableUrl(draft.sourceUrl);
  const draftTitle = normalizeComparableTitle(draft.title);

  const matches: DuplicateMatch[] = [];

  for (const book of existingBooks) {
    // 1. Exact ISBN match
    if (draftIsbns.size > 0) {
      const bookIsbns = normalizeIsbnDigits(book.isbn);
      if (bookIsbns.some((d) => draftIsbns.has(d))) {
        matches.push({
          book,
          reason: 'isbn',
          reasonLabel: 'ISBN 相同',
        });
        continue;
      }
    }

    // 2. Same source URL
    if (draftUrl && book.sourceUrl) {
      if (normalizeComparableUrl(book.sourceUrl) === draftUrl) {
        matches.push({
          book,
          reason: 'url',
          reasonLabel: '来源网页链接相同',
        });
        continue;
      }
    }

    // 3. Normalized title match
    if (draftTitle.length >= 2) {
      const bookTitle = normalizeComparableTitle(book.title);
      if (bookTitle && bookTitle === draftTitle) {
        matches.push({
          book,
          reason: 'title',
          reasonLabel: '书名相同',
        });
      }
    }
  }

  return matches.slice(0, 5);
}

/**
 * Save a confirmed web-clipped catalog draft as a new book in IndexedDB.
 */
export async function saveClippedBookToShelf(
  draft: WebClipperDraft,
): Promise<LocalBookRecord> {
  const cleanTitle = draft.title.trim();
  if (!cleanTitle) {
    throw new Error('书名不能为空。');
  }

  const cleanAuthor = draft.author.trim() || '未知作者';
  const authors = cleanAuthor
    .split(/[；;、,，/]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const translators = draft.translators
    .split(/[；;、,，/]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const nowIso = new Date().toISOString();
  const safeUrl = isSafeHttpUrl(draft.sourceUrl) ? draft.sourceUrl.trim() : null;
  const summaryParts = [
    draft.description.trim() || null,
    translators.length > 0 ? `译者：${translators.join('；')}` : null,
    draft.language.trim() ? `语种：${draft.language.trim()}` : null,
  ].filter(Boolean);

  const record: LocalBookRecord = {
    id: generateLocalBookId('clip'),
    title: cleanTitle,
    author: cleanAuthor,
    authors: authors.length > 0 ? authors : ['未知作者'],
    category: draft.category.trim() || '未分类',
    format: 'catalog',
    sourceKind: 'web-clipper',
    sourceName: draft.sourceName.trim() || '网页采集书目',
    sourceUrl: safeUrl,
    sourceBookId: safeUrl,
    revisionId: null,
    revisionTimestamp: null,
    license:
      draft.accessNote.trim() ||
      '网页公开书目元数据采集；请遵守原网站版权与访问条款。',
    dynasty: null,
    summary: summaryParts.length > 0 ? summaryParts.join('；') : null,
    publisher: draft.publisher.trim() || null,
    publicationYear: draft.publicationYear.trim() || null,
    isbn: draft.isbn.trim() || null,
    holdings: draft.holdings.trim() || null,
    callNumber: null,
    classification: null,
    language: draft.language.trim() || null,
    translators: translators.length > 0 ? translators : null,
    accessType: 'online_only',
    onlineReadUrl: null,
    chapterCount: 0,
    loadedChapterCount: 0,
    totalChars: 0,
    hasCover: false,
    hasOriginalFile: false,
    originalFileName: null,
    originalFileSize: null,
    importedAt: nowIso,
    updatedAt: nowIso,
  };

  return saveBookPackage({
    book: record,
    chapters: [],
  });
}

/**
 * Merge newly extracted non-empty bibliographic metadata into an existing local book
 * without touching its locally stored chapters, cover, or original EPUB/TXT file.
 */
export async function mergeClippedMetadataIntoBook(
  existing: LocalBookRecord,
  draft: WebClipperDraft,
): Promise<LocalBookRecord> {
  const safeUrl = isSafeHttpUrl(draft.sourceUrl) ? draft.sourceUrl.trim() : null;
  const patch: Parameters<typeof updateBookMetadata>[1] = {};

  if (!existing.publisher && draft.publisher.trim()) {
    patch.publisher = draft.publisher.trim();
  }
  if (!existing.publicationYear && draft.publicationYear.trim()) {
    patch.publicationYear = draft.publicationYear.trim();
  }
  if (!existing.isbn && draft.isbn.trim()) {
    patch.isbn = draft.isbn.trim();
  }
  if (!existing.holdings && draft.holdings.trim()) {
    patch.holdings = draft.holdings.trim();
  }
  if (!existing.summary && draft.description.trim()) {
    patch.summary = draft.description.trim();
  }
  if (!existing.sourceUrl && safeUrl) {
    patch.sourceUrl = safeUrl;
  }
  if (!existing.language && draft.language.trim()) {
    patch.language = draft.language.trim();
  }

  return updateBookMetadata(existing.id, patch);
}
