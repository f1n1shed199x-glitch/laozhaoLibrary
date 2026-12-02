import type { BookSourceAccessPolicy } from '../sources/types';

export type NlcChannelId =
  | 'guji'
  | 'ebooks'
  | 'minguo'
  | 'rare_union'
  | 'guji_common';

export interface NlcChannelDescriptor {
  id: NlcChannelId;
  searchType: string;
  showType: string;
  label: string;
  shortLabel: string;
  description: string;
  defaultAccessType: BookSourceAccessPolicy;
  defaultAccessLabel: string;
}

export interface NlcOfficialPortal {
  id: string;
  name: string;
  url: string;
  accessType: BookSourceAccessPolicy;
  note: string;
}

export interface NlcCatalogItem {
  id: string;
  channel: NlcChannelId;
  channelLabel: string;
  searchType: string;
  showType: string;
  indexName: string;
  fid: string;
  title: string;
  authors: string[];
  authorDisplay: string | null;
  publisher: string | null;
  publicationDate: string | null;
  isbn: string | null;
  holdings: string | null;
  extraMeta: string[];
  detailUrl: string;
  accessType: BookSourceAccessPolicy;
  accessLabel: string;
  accessNote: string;
}

export interface NlcVolumeItem {
  label: string;
  readUrl: string | null;
}

export interface NlcCatalogDetail {
  id: string;
  channel: NlcChannelId;
  channelLabel: string;
  searchType: string;
  showType: string;
  indexName: string;
  fid: string;
  title: string;
  pinyinTitle: string | null;
  authors: string[];
  authorDisplay: string | null;
  publisher: string | null;
  publicationDate: string | null;
  publicationPlace: string | null;
  isbn: string | null;
  holdings: string | null;
  callNumber: string | null;
  classification: string | null;
  edition: string | null;
  series: string | null;
  physicalDescription: string | null;
  subjects: string[];
  summary: string | null;
  rawFields: Array<{ label: string; value: string }>;
  volumes: NlcVolumeItem[];
  detailUrl: string;
  onlineReadUrl: string | null;
  accessType: BookSourceAccessPolicy;
  accessLabel: string;
  accessNote: string;
}

export interface NlcSearchPagination {
  page: number;
  pageSize: number;
  totalHits: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export interface NlcSearchResponse {
  ok: true;
  source: {
    id: string;
    name: string;
    portal: string;
    channel: NlcChannelId;
    channelLabel: string;
    upstreamSearchUrl: string;
  };
  query: string;
  results: NlcCatalogItem[];
  pagination: NlcSearchPagination;
  officialPortals: NlcOfficialPortal[];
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

export interface NlcDetailResponse {
  ok: true;
  source: {
    id: string;
    name: string;
    portal: string;
    channel: NlcChannelId;
    channelLabel: string;
  };
  book: NlcCatalogDetail;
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

export type NlcErrorStage =
  | 'browser_offline'
  | 'client_request'
  | 'parameter_validation'
  | 'upstream_timeout'
  | 'upstream_request'
  | 'upstream_http_error'
  | 'upstream_access_denied'
  | 'response_parse'
  | 'unknown';

export interface NlcDetailedError {
  stage: NlcErrorStage;
  stageLabel: string;
  code: string;
  message: string;
  detail: string | null;
  httpStatus: number | null;
  upstreamStatus: number | null;
  clientDurationMs: number;
  officialPortals: NlcOfficialPortal[];
  timestamp: string;
}
