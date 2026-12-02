import type { BookSourceAccessPolicy } from '../sources/types';
import type { ContentBlock } from '../types/wikisource';

export type BookFormat = 'wikisource' | 'epub' | 'txt' | 'catalog';
export type BookSourceKind =
  | 'wikisource'
  | 'nlc'
  | 'openlibrary'
  | 'web-clipper'
  | 'local-upload';

export type LibrarySortBy =
  | 'importedAt_desc'
  | 'importedAt_asc'
  | 'title_asc'
  | 'author_asc';

export const DEFAULT_BOOK_CATEGORIES = [
  '古典文学',
  '史学典籍',
  '哲学思想',
  '诗词歌赋',
  '现代文学',
  '学术研究',
  '未分类',
] as const;

export interface LocalBookRecord {
  id: string;
  title: string;
  author: string;
  authors: string[];
  category: string;
  format: BookFormat;
  sourceKind: BookSourceKind;
  sourceName: string;
  sourceUrl: string | null;
  sourceBookId: string | null;
  revisionId: number | null;
  revisionTimestamp: string | null;
  license: string;
  dynasty: string | null;
  summary: string | null;
  publisher?: string | null;
  publicationYear?: string | null;
  isbn?: string | null;
  holdings?: string | null;
  callNumber?: string | null;
  classification?: string | null;
  language?: string | null;
  translators?: string[] | null;
  accessType?: BookSourceAccessPolicy | null;
  onlineReadUrl?: string | null;
  chapterCount: number;
  loadedChapterCount: number;
  totalChars: number;
  hasCover: boolean;
  hasOriginalFile: boolean;
  originalFileName: string | null;
  originalFileSize: number | null;
  importedAt: string;
  updatedAt: string;
}

export interface LocalChapterRecord {
  id: string; // `${bookId}::${order}`
  bookId: string;
  order: number;
  title: string;
  pageTitle: string | null;
  sourceUrl: string | null;
  loaded: boolean;
  charCount: number;
  blockCount: number;
  blocks: ContentBlock[];
  plainText: string;
  updatedAt: string;
}

export interface LocalChapterMeta {
  id: string;
  bookId: string;
  order: number;
  title: string;
  pageTitle: string | null;
  sourceUrl: string | null;
  loaded: boolean;
  charCount: number;
  blockCount: number;
}

export interface LocalCoverRecord {
  bookId: string;
  mimeType: string;
  blob: Blob;
  updatedAt: string;
}

export interface LocalFileRecord {
  bookId: string;
  fileName: string;
  mimeType: string;
  size: number;
  blob: Blob;
  updatedAt: string;
}

export interface SaveBookPackageInput {
  book: LocalBookRecord;
  chapters: LocalChapterRecord[];
  cover?: {
    blob: Blob;
    mimeType: string;
  } | null;
  originalFile?: {
    fileName: string;
    mimeType: string;
    blob: Blob;
  } | null;
}

export interface LibraryStorageStats {
  bookCount: number;
  chapterCount: number;
  totalChars: number;
  usageBytes: number | null;
  quotaBytes: number | null;
  persisted: boolean | null;
}

export interface ParsedLocalImport {
  format: 'epub' | 'txt';
  title: string;
  author: string;
  authors: string[];
  summary: string | null;
  license: string;
  encoding?: string;
  chapters: Array<{
    order: number;
    title: string;
    blocks: ContentBlock[];
    plainText: string;
    charCount: number;
  }>;
  totalChars: number;
  cover: {
    blob: Blob;
    mimeType: string;
  } | null;
  originalFile: File;
}
