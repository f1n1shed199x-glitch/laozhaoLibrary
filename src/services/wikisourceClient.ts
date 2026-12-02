import type {
  DetailedApiError,
  FailureStage,
  HealthResponse,
  WikisourceBookResponse,
  WikisourcePageResponse,
  WikisourceSearchResponse,
} from '../types/wikisource';

const STAGE_LABELS: Record<FailureStage, string> = {
  functions_connection: 'Pages Functions 网络连接阶段',
  functions_not_available: 'Pages Functions 接口可用性阶段',
  parameter_validation: '请求参数校验阶段',
  upstream_request: '中文维基文库上游请求阶段',
  upstream_api_error: '维基文库 API 业务返回阶段',
  response_parse: '上游响应解析阶段',
  functions_runtime: 'Pages Functions 运行时阶段',
  unknown: '未知请求阶段',
};

export function getStageLabel(stage: FailureStage): string {
  return STAGE_LABELS[stage] || STAGE_LABELS.unknown;
}

/**
 * Validate that an external link belongs strictly to zh.wikisource.org over HTTPS.
 */
export function isSafeWikisourceUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'zh.wikisource.org';
  } catch {
    return false;
  }
}

export class WikisourceClientError extends Error {
  public readonly info: DetailedApiError;

  constructor(info: DetailedApiError) {
    super(info.message);
    this.name = 'WikisourceClientError';
    this.info = info;
  }
}

function normalizeServerStage(rawStage: unknown): FailureStage {
  if (typeof rawStage === 'string' && rawStage in STAGE_LABELS) {
    return rawStage as FailureStage;
  }
  return 'unknown';
}

async function fetchSameOriginJson<T>(
  path: string,
  signal?: AbortSignal,
): Promise<{ data: T; clientDurationMs: number; httpStatus: number }> {
  const startedAt = performance.now();
  let response: Response;

  try {
    response = await fetch(path, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
      signal,
    });
  } catch (err) {
    const clientDurationMs = Math.round(performance.now() - startedAt);
    const isAbort =
      err instanceof DOMException && err.name === 'AbortError';

    throw new WikisourceClientError({
      stage: 'functions_connection',
      stageLabel: getStageLabel('functions_connection'),
      code: isAbort ? 'REQUEST_ABORTED' : 'NETWORK_FETCH_FAILED',
      message: isAbort
        ? '请求已被取消或超过客户端等待时间。'
        : '无法连接到同源 Pages Functions 接口，请检查当前网络环境或站点部署状态。',
      detail: err instanceof Error ? err.message : String(err),
      httpStatus: null,
      upstreamStatus: null,
      clientDurationMs,
      timestamp: new Date().toISOString(),
    });
  }

  const clientDurationMs = Math.round(performance.now() - startedAt);
  const contentType = response.headers.get('content-type') || '';
  const rawText = await response.text();

  let parsed: Record<string, unknown> | null = null;
  if (contentType.includes('application/json') || rawText.trim().startsWith('{')) {
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  // If the server returned non-JSON (e.g. SPA HTML fallback when functions/ wasn't deployed)
  if (!parsed) {
    const snippet = rawText.trim().slice(0, 120);
    throw new WikisourceClientError({
      stage: 'functions_not_available',
      stageLabel: getStageLabel('functions_not_available'),
      code: 'NON_JSON_RESPONSE',
      message: `接口 ${path.split('?')[0]} 未返回有效的 JSON 数据（HTTP ${response.status}），Pages Functions 可能未正确部署或未生效。`,
      detail: snippet ? `响应片段: ${snippet}` : `Content-Type: ${contentType || '未知'}`,
      httpStatus: response.status,
      upstreamStatus: null,
      clientDurationMs,
      timestamp: new Date().toISOString(),
    });
  }

  if (!response.ok || parsed.ok === false) {
    const errObj =
      parsed.error && typeof parsed.error === 'object'
        ? (parsed.error as Record<string, unknown>)
        : {};
    const stage = normalizeServerStage(parsed.stage);

    throw new WikisourceClientError({
      stage,
      stageLabel: getStageLabel(stage),
      code: typeof errObj.code === 'string' ? errObj.code : `HTTP_${response.status}`,
      message:
        typeof errObj.message === 'string'
          ? errObj.message
          : `接口返回异常状态码（HTTP ${response.status}）。`,
      detail: typeof errObj.detail === 'string' ? errObj.detail : null,
      httpStatus: response.status,
      upstreamStatus:
        typeof errObj.upstreamStatus === 'number' ? errObj.upstreamStatus : null,
      clientDurationMs,
      timestamp: new Date().toISOString(),
    });
  }

  return {
    data: parsed as unknown as T,
    clientDurationMs,
    httpStatus: response.status,
  };
}

export async function checkFunctionsHealth(
  signal?: AbortSignal,
): Promise<HealthResponse> {
  const { data, clientDurationMs, httpStatus } = await fetchSameOriginJson<
    Omit<HealthResponse, 'clientDurationMs' | 'httpStatus'>
  >('/api/health', signal);

  return {
    ...data,
    clientDurationMs,
    httpStatus,
  };
}

export async function searchWikisource(
  query: string,
  options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
): Promise<WikisourceSearchResponse> {
  const params = new URLSearchParams();
  params.set('q', query.trim());
  if (typeof options.limit === 'number') {
    params.set('limit', String(options.limit));
  }
  if (typeof options.offset === 'number' && options.offset > 0) {
    params.set('offset', String(options.offset));
  }

  const { data, clientDurationMs, httpStatus } = await fetchSameOriginJson<
    Omit<WikisourceSearchResponse, 'clientDurationMs' | 'httpStatus'>
  >(`/api/wikisource/search?${params.toString()}`, options.signal);

  return {
    ...data,
    clientDurationMs,
    httpStatus,
  };
}

export async function fetchWikisourcePage(
  title: string,
  signal?: AbortSignal,
): Promise<WikisourcePageResponse> {
  const params = new URLSearchParams();
  params.set('title', title.trim());

  const { data, clientDurationMs, httpStatus } = await fetchSameOriginJson<
    Omit<WikisourcePageResponse, 'clientDurationMs' | 'httpStatus'>
  >(`/api/wikisource/page?${params.toString()}`, signal);

  return {
    ...data,
    clientDurationMs,
    httpStatus,
  };
}

export async function fetchWikisourceBook(
  title: string,
  signal?: AbortSignal,
): Promise<WikisourceBookResponse> {
  const params = new URLSearchParams();
  params.set('title', title.trim());

  const { data, clientDurationMs, httpStatus } = await fetchSameOriginJson<
    Omit<WikisourceBookResponse, 'clientDurationMs' | 'httpStatus'>
  >(`/api/wikisource/book?${params.toString()}`, signal);

  return {
    ...data,
    clientDurationMs,
    httpStatus,
  };
}
