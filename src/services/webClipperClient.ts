import type {
  WebClipperDetailedError,
  WebClipperErrorStage,
  WebClipperExtractResponse,
} from '../types/webClipper';

const STAGE_LABELS: Record<WebClipperErrorStage, string> = {
  browser_offline: '浏览器网络离线',
  client_request: '浏览器 → Pages Functions 请求失败',
  parameter_validation: '请求参数校验失败',
  url_validation: '网址安全校验未通过',
  upstream_timeout: '读取目标网页超时',
  upstream_request: '连接目标网页失败',
  upstream_http_error: '目标网页 HTTP 状态异常',
  upstream_access_denied: '目标网站拒绝公开访问或需登录',
  content_type_rejected: '非公开 HTML 网页链接',
  response_too_large: '目标网页体积超过限制',
  response_parse: '网页书目解析失败',
  unknown: '未知请求阶段',
};

export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeHttpsUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export class WebClipperClientError extends Error {
  public readonly info: WebClipperDetailedError;

  constructor(info: WebClipperDetailedError) {
    super(info.message);
    this.name = 'WebClipperClientError';
    this.info = info;
  }
}

function normalizeStage(stage: unknown): WebClipperErrorStage {
  if (typeof stage === 'string' && stage in STAGE_LABELS) {
    return stage as WebClipperErrorStage;
  }
  return 'unknown';
}

export async function extractWebBookMetadata(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<WebClipperExtractResponse> {
  const startedAt = performance.now();
  const cleanUrl = rawUrl.trim();

  if (!cleanUrl) {
    throw new WebClipperClientError({
      stage: 'url_validation',
      stageLabel: STAGE_LABELS.url_validation,
      code: 'MISSING_URL',
      message: '请先粘贴需要采集的图书网页地址（https:// 或 http://）。',
      detail: null,
      httpStatus: 400,
      upstreamStatus: null,
      clientDurationMs: 0,
      timestamp: new Date().toISOString(),
    });
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new WebClipperClientError({
      stage: 'browser_offline',
      stageLabel: STAGE_LABELS.browser_offline,
      code: 'BROWSER_OFFLINE',
      message: '当前浏览器处于离线状态，无法采集网页书目。',
      detail: 'navigator.onLine === false',
      httpStatus: null,
      upstreamStatus: null,
      clientDurationMs: Math.round(performance.now() - startedAt),
      timestamp: new Date().toISOString(),
    });
  }

  let res: Response;
  try {
    res = await fetch('/api/clipper/extract', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ url: cleanUrl }),
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new WebClipperClientError({
      stage: 'client_request',
      stageLabel: STAGE_LABELS.client_request,
      code: 'CLIENT_FETCH_FAILED',
      message: '无法请求同源 Pages Functions 网页采集接口。',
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
    throw new WebClipperClientError({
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
    throw new WebClipperClientError({
      stage,
      stageLabel: STAGE_LABELS[stage],
      code:
        typeof errObj.code === 'string'
          ? errObj.code
          : `HTTP_${res.status || 500}`,
      message:
        typeof errObj.message === 'string'
          ? errObj.message
          : `网页采集失败（HTTP ${res.status}）。`,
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
    ...(payload as unknown as WebClipperExtractResponse),
    clientDurationMs,
    httpStatus: res.status,
  };
}
