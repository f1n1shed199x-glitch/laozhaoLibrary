import type { BookSourceAccessPolicy } from '../sources/types';

export type ClipperConfidence = 'high' | 'medium' | 'low';

export interface ExtractedWebBook {
  title: string;
  subtitle: string | null;
  authors: string[];
  authorDisplay: string | null;
  translators: string[];
  editors: string[];
  publisher: string | null;
  publicationYear: string | null;
  isbn: string | null;
  isbns: string[];
  language: string | null;
  description: string | null;
  coverUrl: string | null;
  subjects: string[];
  holdings: string | null;
  sourceUrl: string;
  finalUrl: string;
  sourceDomain: string;
  sourceName: string;
  layersUsed: string[];
  provenance: Record<string, string>;
  confidence: ClipperConfidence;
  accessType: BookSourceAccessPolicy;
  accessNote: string;
}

export interface WebClipperExtractResponse {
  ok: true;
  extracted: ExtractedWebBook;
  meta: {
    runtime: string;
    upstreamDurationMs: number;
    totalDurationMs: number;
    responseBytes: number;
    upstreamStatus: number;
    timestamp: string;
  };
  clientDurationMs: number;
  httpStatus: number;
}

export type WebClipperErrorStage =
  | 'browser_offline'
  | 'client_request'
  | 'parameter_validation'
  | 'url_validation'
  | 'upstream_timeout'
  | 'upstream_request'
  | 'upstream_http_error'
  | 'upstream_access_denied'
  | 'content_type_rejected'
  | 'response_too_large'
  | 'response_parse'
  | 'unknown';

export interface WebClipperDetailedError {
  stage: WebClipperErrorStage;
  stageLabel: string;
  code: string;
  message: string;
  detail: string | null;
  httpStatus: number | null;
  upstreamStatus: number | null;
  clientDurationMs: number;
  timestamp: string;
}

export interface WebClipperDraft {
  title: string;
  author: string;
  translators: string;
  publisher: string;
  publicationYear: string;
  isbn: string;
  language: string;
  holdings: string;
  category: string;
  description: string;
  sourceName: string;
  sourceUrl: string;
  accessNote: string;
}
