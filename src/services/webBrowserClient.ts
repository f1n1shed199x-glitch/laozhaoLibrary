import type {
  DetectedSearchForm,
  WebBrowseErrorInfo,
  WebBrowseResponse,
} from '../types/webBrowser';

export class WebBrowseClientError extends Error {
  public readonly info: WebBrowseErrorInfo;

  constructor(info: WebBrowseErrorInfo) {
    super(info.message);
    this.name = 'WebBrowseClientError';
    this.info = info;
  }
}

/**
 * Inspect and fetch universal readable / interactive metadata for ANY public webpage
 * via /api/web/browse. Always optional — failures must never prevent direct iframe browsing.
 */
export async function fetchWebBrowsePage(
  url: string,
  signal?: AbortSignal,
): Promise<WebBrowseResponse> {
  const startedAt = performance.now();

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new WebBrowseClientError({
      stage: 'browser_offline',
      code: 'BROWSER_OFFLINE',
      message: '当前浏览器处于离线状态。',
      detail: null,
      httpStatus: null,
      upstreamStatus: null,
    });
  }

  let res: Response;
  try {
    res = await fetch('/api/web/browse', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ url }),
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new WebBrowseClientError({
      stage: 'client_request',
      code: 'CLIENT_FETCH_FAILED',
      message: '无法连接内置网页辅助服务，仍可在内置原网页或新标签页中直接浏览。',
      detail: err instanceof Error ? err.message : String(err),
      httpStatus: null,
      upstreamStatus: null,
    });
  }

  const clientDurationMs = Math.round(performance.now() - startedAt);
  const rawText = await res.text();

  let payload: Record<string, unknown> | null = null;
  try {
    payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
  } catch {
    throw new WebBrowseClientError({
      stage: 'response_parse',
      code: 'NON_JSON_RESPONSE',
      message: `接口返回了非 JSON 响应（HTTP ${res.status}）。`,
      detail: rawText.slice(0, 140) || null,
      httpStatus: res.status,
      upstreamStatus: null,
    });
  }

  if (!res.ok || !payload || payload.ok !== true) {
    const errObj =
      payload && typeof payload.error === 'object' && payload.error !== null
        ? (payload.error as Record<string, unknown>)
        : {};
    throw new WebBrowseClientError({
      stage: typeof payload?.stage === 'string' ? payload.stage : 'unknown',
      code:
        typeof errObj.code === 'string'
          ? errObj.code
          : `HTTP_${res.status || 500}`,
      message:
        typeof errObj.message === 'string'
          ? errObj.message
          : '该网页暂时无法自动提取文本，但您仍可直接浏览原网页。',
      detail: typeof errObj.detail === 'string' ? errObj.detail : null,
      httpStatus: res.status,
      upstreamStatus:
        typeof errObj.upstreamStatus === 'number'
          ? errObj.upstreamStatus
          : null,
    });
  }

  return {
    ...(payload as unknown as WebBrowseResponse),
    clientDurationMs,
    httpStatus: res.status,
  };
}

/**
 * Build a target search URL from a detected HTML GET search form on the webpage.
 */
export function buildSearchUrlFromForm(
  form: DetectedSearchForm,
  keyword: string,
): string | null {
  try {
    const target = new URL(form.actionUrl);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return null;
    }
    for (const [k, v] of Object.entries(form.hiddenParams || {})) {
      target.searchParams.set(k, v);
    }
    target.searchParams.set(form.queryParam, keyword.trim());
    return target.toString();
  } catch {
    return null;
  }
}

/**
 * Build a target search URL from a saved custom site's searchUrlTemplate (e.g. "...?q={query}").
 */
export function buildSearchUrlFromTemplate(
  template: string,
  keyword: string,
): string | null {
  const encoded = encodeURIComponent(keyword.trim());
  const built = template.includes('{query}')
    ? template.replace(/\{query\}/g, encoded)
    : `${template}${template.includes('?') ? '&' : '?'}q=${encoded}`;
  try {
    const parsed = new URL(built);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
