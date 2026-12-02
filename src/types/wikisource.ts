export interface SnippetToken {
  text: string;
  match: boolean;
}

export interface WikisourceSearchResult {
  pageId: number;
  title: string;
  bookTitle: string;
  isSubpage: boolean;
  snippet: string;
  snippetTokens: SnippetToken[];
  wordCount: number;
  sizeBytes: number;
  updatedAt: string | null;
  sourceUrl: string;
}

export interface WikisourceSearchPagination {
  limit: number;
  offset: number;
  totalHits: number;
  hasMore: boolean;
  nextOffset: number | null;
}

export interface ProxyMeta {
  runtime: string;
  upstream: string;
  upstreamStatus: number;
  durationMs: number;
  upstreamDurationMs: number;
  responseBytes: number;
  timestamp: string;
}

export interface WikisourceSearchResponse {
  ok: true;
  query: string;
  pagination: WikisourceSearchPagination;
  results: WikisourceSearchResult[];
  meta: ProxyMeta;
  clientDurationMs: number;
  httpStatus: number;
}

export interface ContentBlock {
  type: 'heading' | 'paragraph' | 'quote' | 'list-item' | 'verse';
  level?: number;
  text: string;
}

export interface WikisourceSection {
  index: string;
  level: number;
  title: string;
  anchor: string;
}

export interface WikisourceSubpage {
  title: string;
  label: string;
  sourceUrl: string;
}

export interface WikisourcePageData {
  pageId: number;
  revId: number;
  requestedTitle: string;
  title: string;
  displayTitle: string;
  sourceUrl: string;
  redirects: Array<{ from: string; to: string }>;
  isEmpty: boolean;
  charCount: number;
  blockCount: number;
  truncated: boolean;
  blocks: ContentBlock[];
  sections: WikisourceSection[];
  subpages: WikisourceSubpage[];
}

export interface WikisourcePageResponse {
  ok: true;
  page: WikisourcePageData;
  meta: ProxyMeta;
  clientDurationMs: number;
  httpStatus: number;
}

export interface HealthResponse {
  ok: true;
  service: string;
  runtime: string;
  upstreamTarget: string;
  timestamp: string;
  clientDurationMs: number;
  httpStatus: number;
}

export type FailureStage =
  | 'functions_connection'
  | 'functions_not_available'
  | 'parameter_validation'
  | 'upstream_request'
  | 'upstream_api_error'
  | 'response_parse'
  | 'functions_runtime'
  | 'unknown';

export interface DetailedApiError {
  stage: FailureStage;
  stageLabel: string;
  code: string;
  message: string;
  detail: string | null;
  httpStatus: number | null;
  upstreamStatus: number | null;
  clientDurationMs: number;
  timestamp: string;
}

export type StageStatus = 'idle' | 'running' | 'success' | 'error';

export interface DiagnosticStageState {
  status: StageStatus;
  summary: string;
  durationMs: number | null;
  httpStatus: number | null;
  detail: string | null;
}

export interface DiagnosticReport {
  lastRunAt: string | null;
  totalDurationMs: number | null;
  keyword: string;
  runtime: string | null;
  pagesStage: DiagnosticStageState;
  functionsStage: DiagnosticStageState;
  wikisourceStage: DiagnosticStageState;
  error: DetailedApiError | null;
  searchResponse: WikisourceSearchResponse | null;
}
