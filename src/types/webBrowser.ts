import type { ContentBlock } from './wikisource';

export type BrowserViewMode = 'iframe' | 'reader';

export interface CustomWebSite {
  id: string;
  name: string;
  url: string;
  searchUrlTemplate: string | null;
  note: string | null;
  preferredMode: BrowserViewMode;
  createdAt: string;
  lastVisitedAt: string | null;
}

export interface DetectedSearchForm {
  actionUrl: string;
  queryParam: string;
  placeholder: string;
  hiddenParams: Record<string, string>;
}

export interface ExtractedWebLink {
  label: string;
  url: string;
  sameHost: boolean;
}

export interface ExtractedPaginationLink {
  label: string;
  url: string;
}

export interface WebBrowsePageData {
  url: string;
  hostname: string;
  title: string;
  author: string | null;
  description: string | null;
  canEmbedIframe: boolean;
  embedBlockedReason: string | null;
  searchForms: DetectedSearchForm[];
  blocks: ContentBlock[];
  totalChars: number;
  links: ExtractedWebLink[];
  paginationLinks: ExtractedPaginationLink[];
}

export interface WebBrowseResponse {
  ok: true;
  page: WebBrowsePageData;
  meta: {
    runtime: string;
    upstreamStatus: number;
    responseBytes: number;
    upstreamDurationMs: number;
    totalDurationMs: number;
    timestamp: string;
  };
  clientDurationMs: number;
  httpStatus: number;
}

export interface WebBrowseErrorInfo {
  stage: string;
  code: string;
  message: string;
  detail: string | null;
  httpStatus: number | null;
  upstreamStatus: number | null;
}
