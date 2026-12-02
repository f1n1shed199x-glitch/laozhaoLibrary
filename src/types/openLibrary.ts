import type { BookSourceAccessPolicy } from '../sources/types';

export type OpenLibrarySearchMode = 'keyword' | 'isbn' | 'author';
export type OpenLibraryLangFilter = 'all' | 'chi' | 'eng';

export interface OpenLibrarySearchItem {
  workId: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  authorDisplay: string | null;
  firstPublishYear: string | null;
  publishers: string[];
  publisherDisplay: string | null;
  isbns: string[];
  primaryIsbn: string | null;
  languages: string[];
  subjects: string[];
  editionCount: number;
  ebookAccessRaw: string;
  detailUrl: string;
  onlineReadUrl: string | null;
  accessType: BookSourceAccessPolicy;
  accessLabel: string;
  accessNote: string;
}

export interface OpenLibraryWorkDetail {
  workId: string;
  title: string;
  description: string | null;
  subjects: string[];
  firstPublishDate: string | null;
  detailUrl: string;
}

export interface OpenLibrarySearchResponse {
  ok: true;
  source: {
    id: string;
    name: string;
    domain: string;
    mode: OpenLibrarySearchMode;
    lang: OpenLibraryLangFilter;
  };
  query: string;
  results: OpenLibrarySearchItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalHits: number;
    totalPages: number;
    hasPrev: boolean;
    hasNext: boolean;
  };
  meta: {
    runtime: string;
    upstreamDurationMs: number;
    totalDurationMs: number;
    responseBytes: number;
    timestamp: string;
  };
  clientDurationMs: number;
  httpStatus: number;
}

export interface OpenLibraryWorkResponse {
  ok: true;
  work: OpenLibraryWorkDetail;
  meta: {
    runtime: string;
    upstreamDurationMs: number;
    totalDurationMs: number;
    responseBytes: number;
    timestamp: string;
  };
  clientDurationMs: number;
  httpStatus: number;
}

export type OpenLibraryErrorStage =
  | 'browser_offline'
  | 'client_request'
  | 'parameter_validation'
  | 'upstream_timeout'
  | 'upstream_request'
  | 'upstream_http_error'
  | 'response_parse'
  | 'unknown';

export interface OpenLibraryDetailedError {
  stage: OpenLibraryErrorStage;
  stageLabel: string;
  code: string;
  message: string;
  detail: string | null;
  httpStatus: number | null;
  upstreamStatus: number | null;
  clientDurationMs: number;
  timestamp: string;
}
