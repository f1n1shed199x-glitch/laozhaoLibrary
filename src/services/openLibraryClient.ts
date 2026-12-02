import type {
  OpenLibraryDetailedError,
  OpenLibraryErrorStage,
  OpenLibraryLangFilter,
  OpenLibrarySearchMode,
  OpenLibrarySearchResponse,
  OpenLibraryWorkResponse,
} from '../types/openLibrary';

const STAGE_LABELS: Record<OpenLibraryErrorStage, string> = {
  browser_offline: '浏览器网络离线',
  client_request: '浏览器 → Pages Functions 请求失败',
  parameter_validation: '检索参数校验失败',
  upstream_timeout: 'Pages Functions → Open Library 超时',
  upstream_request: 'Pages Functions → Open Library 连接失败',
  upstream_http_error: 'Open Library 上游 HTTP 异常',
  response_parse: '响应内容解析失败',
  unknown: '未知请求阶段',
};

const SAFE_OPEN_CATALOG_HOSTS = new Set([
  'openlibrary.org',
  'www.openlibrary.org',
  'archive.org',
  'www.archive.org',
]);

export function isSafeOpenLibraryUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    return SAFE_OPEN_CATALOG_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export class OpenLibraryClientError extends Error {
  public readonly info: OpenLibraryDetailedError;

  constructor(info: OpenLibraryDetailedError) {
    super(info.message);
    this.name = 'OpenLibraryClientError';
    this.info = info;
  }
}

function normalizeStage(stage: unknown): OpenLibraryErrorStage {
  if (typeof stage === 'string' && stage in STAGE_LABELS) {
    return stage as OpenLibraryErrorStage;
  }
  return 'unknown';
}

async function requestJson<T extends { ok: true }>(
  url: string,
  signal?: AbortSignal,
): Promise<T & { clientDurationMs: number; httpStatus: number }> {
  const startedAt = performance.now();

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OpenLibraryClientError({
      stage: 'browser_offline',
      stageLabel: STAGE_LABELS.browser_offline,
      code: 'BROWSER_OFFLINE',
      message: '当前浏览器处于离线状态，无法访问 Open Library 书目接口。',
      detail: 'navigator.onLine === false',
      httpStatus: null,
      upstreamStatus: null,
      clientDurationMs: Math.round(performance.now() - startedAt),
      timestamp: new Date().toISOString(),
    });
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new OpenLibraryClientError({
      stage: 'client_request',
      stageLabel: STAGE_LABELS.client_request,
      code: 'CLIENT_FETCH_FAILED',
      message: '无法请求同源 Pages Functions 国际书目接口。',
      detail: err instanceof Error ? err.message : String(err),
      httpStatus: null,
      upstreamStatus: null,
      clientDurationMs: Math.round(performance.now() - startedAt),
      timestamp: new Date().toISOString(),
    });
  }

  const clientDurationMs = Math.round(performance.now() - startedAt);
  const rawText = await res.text();
  let payload: Record<string, unknown> | null = null;
  try {
    payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
  } catch {
    throw new OpenLibraryClientError({
      stage: 'response_parse',
      stageLabel: STAGE_LABELS.response_parse,
      code: 'NON_JSON_RESPONSE',
      message: `接口返回了非 JSON 响应（HTTP ${res.status}）。`,
      detail: rawText.slice(0, 180) || null,
      httpStatus: res.status,
      upstreamStatus: null,
      clientDurationMs,
      timestamp: new Date().toISOString(),
    });
  }

  if (!res.ok || !payload || payload.ok !== true) {
    const errObj =
      payload && typeof payload.error === 'object' && payload.error !== null
        ? (payload.error as Record<string, unknown>)
        : {};
    const stage = normalizeStage(payload?.stage);
    throw new OpenLibraryClientError({
      stage,
      stageLabel: STAGE_LABELS[stage],
      code:
        typeof errObj.code === 'string'
          ? errObj.code
          : `HTTP_${res.status || 500}`,
      message:
        typeof errObj.message === 'string'
          ? errObj.message
          : `国际书目接口请求失败（HTTP ${res.status}）。`,
      detail: typeof errObj.detail === 'string' ? errObj.detail : null,
      httpStatus: res.status,
      upstreamStatus:
        typeof errObj.upstreamStatus === 'number'
          ? errObj.upstreamStatus
          : null,
      clientDurationMs,
      timestamp: new Date().toISOString(),
    });
  }

  return {
    ...(payload as unknown as T),
    clientDurationMs,
    httpStatus: res.status,
  };
}

export async function searchOpenLibrary(
  query: string,
  options: {
    mode?: OpenLibrarySearchMode;
    lang?: OpenLibraryLangFilter;
    page?: number;
    limit?: number;
    signal?: AbortSignal;
  } = {},
): Promise<OpenLibrarySearchResponse> {
  const params = new URLSearchParams();
  params.set('q', query.trim());
  params.set('mode', options.mode || 'keyword');
  params.set('lang', options.lang || 'all');
  params.set('page', String(options.page ?? 1));
  params.set('limit', String(options.limit ?? 12));

  return requestJson<OpenLibrarySearchResponse>(
    `/api/openlibrary/search?${params.toString()}`,
    options.signal,
  );
}

export async function fetchOpenLibraryWork(
  workId: string,
  signal?: AbortSignal,
): Promise<OpenLibraryWorkResponse> {
  const params = new URLSearchParams();
  params.set('workId', workId.trim());
  return requestJson<OpenLibraryWorkResponse>(
    `/api/openlibrary/work?${params.toString()}`,
    signal,
  );
}
