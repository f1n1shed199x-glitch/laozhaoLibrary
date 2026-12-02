import type {
  NlcChannelId,
  NlcDetailedError,
  NlcDetailResponse,
  NlcErrorStage,
  NlcOfficialPortal,
  NlcSearchResponse,
} from '../types/nlc';

const STAGE_LABELS: Record<NlcErrorStage, string> = {
  browser_offline: '浏览器网络离线',
  client_request: '浏览器 → Pages Functions 请求失败',
  parameter_validation: '请求参数校验失败',
  upstream_timeout: 'Pages Functions → 国家图书馆超时',
  upstream_request: 'Pages Functions → 国家图书馆连接失败',
  upstream_http_error: '国家图书馆上游 HTTP 异常',
  upstream_access_denied: '国家图书馆访问权限限制',
  response_parse: '国家图书馆页面结构解析失败',
  unknown: '未知请求阶段',
};

export function buildFallbackNlcPortals(query = ''): NlcOfficialPortal[] {
  const q = query.trim();
  const encoded = encodeURIComponent(q);
  return [
    {
      id: 'nlc-opac',
      name: '国家图书馆 OPAC 馆藏目录',
      url: 'http://opac.nlc.cn/F/?func=file&file_name=login-session',
      accessType: 'auth_required',
      note: '完整中外文馆藏书目、ISBN 与实体借阅状态查询（跨境直连较慢，建议浏览器直接打开）。',
    },
    {
      id: 'nlc-read-guji',
      name: '中华古籍资源库（读者云门户）',
      url: q
        ? `http://read.nlc.cn/allSearch/searchList?searchType=10024&showType=1&pageNo=1&searchWord=${encoded}`
        : 'http://read.nlc.cn/thematDataSearch/toGujiIndex',
      accessType: 'online_only',
      note: '公开数字化古籍影像，官方页面支持免费在线阅览。',
    },
    {
      id: 'nlc-read-ebooks',
      name: '读者云门户 · 中文电子图书',
      url: q
        ? `http://read.nlc.cn/allSearch/searchList?searchType=1&showType=1&pageNo=1&searchWord=${encoded}`
        : 'http://read.nlc.cn/allSearch/searchList?searchType=1&showType=1&pageNo=1',
      accessType: 'auth_required',
      note: '公开检索电子书书目；全文受版权保护需馆内用机或授权访问。',
    },
    {
      id: 'nlc-guji-smart',
      name: '中华古籍智慧化服务平台',
      url: 'https://guji.nlc.cn/',
      accessType: 'online_only',
      note: '国家图书馆新版古籍阅览与全文检索官方入口。',
    },
    {
      id: 'nlc-wenjin',
      name: '国家图书馆 · 文津搜索',
      url: 'http://find.nlc.cn/',
      accessType: 'auth_required',
      note: '一站式跨库学术与馆藏发现平台，部分外购数据库需读者证登录。',
    },
  ];
}

export function isSafeNlcUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === 'nlc.cn' || host.endsWith('.nlc.cn');
  } catch {
    return false;
  }
}

export class NlcClientError extends Error {
  public readonly info: NlcDetailedError;

  constructor(info: NlcDetailedError) {
    super(info.message);
    this.name = 'NlcClientError';
    this.info = info;
  }
}

function normalizeStage(stage: unknown): NlcErrorStage {
  if (typeof stage === 'string' && stage in STAGE_LABELS) {
    return stage as NlcErrorStage;
  }
  return 'unknown';
}

async function requestNlcJson<T extends { ok: true }>(
  url: string,
  fallbackQuery: string,
  signal?: AbortSignal,
): Promise<T & { clientDurationMs: number; httpStatus: number }> {
  const startedAt = performance.now();

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new NlcClientError({
      stage: 'browser_offline',
      stageLabel: STAGE_LABELS.browser_offline,
      code: 'BROWSER_OFFLINE',
      message: '当前浏览器处于离线状态，无法访问国家图书馆书目接口。',
      detail: 'navigator.onLine === false',
      httpStatus: null,
      upstreamStatus: null,
      clientDurationMs: Math.round(performance.now() - startedAt),
      officialPortals: buildFallbackNlcPortals(fallbackQuery),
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
    throw new NlcClientError({
      stage: 'client_request',
      stageLabel: STAGE_LABELS.client_request,
      code: 'CLIENT_FETCH_FAILED',
      message: '无法请求同源 Pages Functions 国家图书馆接口。',
      detail: err instanceof Error ? err.message : String(err),
      httpStatus: null,
      upstreamStatus: null,
      clientDurationMs: Math.round(performance.now() - startedAt),
      officialPortals: buildFallbackNlcPortals(fallbackQuery),
      timestamp: new Date().toISOString(),
    });
  }

  const clientDurationMs = Math.round(performance.now() - startedAt);
  const rawText = await res.text();
  let payload: Record<string, unknown> | null = null;
  try {
    payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
  } catch {
    throw new NlcClientError({
      stage: 'response_parse',
      stageLabel: STAGE_LABELS.response_parse,
      code: 'NON_JSON_RESPONSE',
      message: `接口返回了非 JSON 响应（HTTP ${res.status}），请确认 Pages Functions 已部署。`,
      detail: rawText.slice(0, 180) || null,
      httpStatus: res.status,
      upstreamStatus: null,
      clientDurationMs,
      officialPortals: buildFallbackNlcPortals(fallbackQuery),
      timestamp: new Date().toISOString(),
    });
  }

  if (!res.ok || !payload || payload.ok !== true) {
    const errObj =
      payload && typeof payload.error === 'object' && payload.error !== null
        ? (payload.error as Record<string, unknown>)
        : {};
    const stage = normalizeStage(payload?.stage);
    const portals = Array.isArray(payload?.officialPortals)
      ? (payload.officialPortals as NlcOfficialPortal[])
      : buildFallbackNlcPortals(fallbackQuery);

    throw new NlcClientError({
      stage,
      stageLabel: STAGE_LABELS[stage],
      code:
        typeof errObj.code === 'string'
          ? errObj.code
          : `HTTP_${res.status || 500}`,
      message:
        typeof errObj.message === 'string'
          ? errObj.message
          : `国家图书馆书目接口请求失败（HTTP ${res.status}）。`,
      detail: typeof errObj.detail === 'string' ? errObj.detail : null,
      httpStatus: res.status,
      upstreamStatus:
        typeof errObj.upstreamStatus === 'number'
          ? errObj.upstreamStatus
          : null,
      clientDurationMs,
      officialPortals: portals,
      timestamp: new Date().toISOString(),
    });
  }

  return {
    ...(payload as unknown as T),
    clientDurationMs,
    httpStatus: res.status,
  };
}

export async function searchNlcCatalog(
  query: string,
  options: {
    channel?: NlcChannelId;
    page?: number;
    signal?: AbortSignal;
  } = {},
): Promise<NlcSearchResponse> {
  const params = new URLSearchParams();
  params.set('q', query.trim());
  params.set('channel', options.channel || 'guji');
  params.set('page', String(options.page ?? 1));

  return requestNlcJson<NlcSearchResponse>(
    `/api/nlc/search?${params.toString()}`,
    query,
    options.signal,
  );
}

export async function fetchNlcBookDetail(
  paramsInput: {
    searchType: string;
    showType?: string;
    indexName: string;
    fid: string;
  },
  signal?: AbortSignal,
): Promise<NlcDetailResponse> {
  const params = new URLSearchParams();
  params.set('searchType', paramsInput.searchType);
  if (paramsInput.showType) {
    params.set('showType', paramsInput.showType);
  }
  params.set('indexName', paramsInput.indexName);
  params.set('fid', paramsInput.fid);

  return requestNlcJson<NlcDetailResponse>(
    `/api/nlc/detail?${params.toString()}`,
    '',
    signal,
  );
}
