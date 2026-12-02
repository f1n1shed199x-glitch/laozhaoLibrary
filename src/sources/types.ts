import type {
  LoadedChapterContent,
  StructuredChapter,
  WikisourceBookResponse,
  WikisourceSearchResponse,
} from '../types/wikisource';

export type BookSourceAccessPolicy =
  | 'public_downloadable'
  | 'online_only'
  | 'auth_required';

export interface BookSourceCapabilities {
  search: boolean;
  bookDetail: boolean;
  chapterContent: boolean;
  pagination: boolean;
  accessPolicy: BookSourceAccessPolicy;
}

export interface BookSourceConnector {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly domain: string;
  readonly description: string;
  readonly capabilities: BookSourceCapabilities;
  search: (
    query: string,
    options?: { limit?: number; offset?: number; signal?: AbortSignal },
  ) => Promise<WikisourceSearchResponse>;
  getBookDetail: (
    bookTitle: string,
    signal?: AbortSignal,
  ) => Promise<WikisourceBookResponse>;
  getChapterContent: (
    chapter: StructuredChapter,
    signal?: AbortSignal,
  ) => Promise<LoadedChapterContent>;
}
