import express from 'express';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import { lookup as dnsLookup } from 'node:dns/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  handleHealthRequest,
  handleWikisourceBook,
  handleWikisourcePage,
  handleWikisourceSearch,
} from './shared/wikisourceProxy.js';
import {
  handleNlcDetail,
  handleNlcSearch,
} from './shared/nlcProxy.js';
import {
  handleOpenLibrarySearch,
  handleOpenLibraryWork,
} from './shared/openLibraryProxy.js';
import {
  isPrivateOrReservedIpv4,
  isPrivateOrReservedIpv6,
} from './shared/networkGuard.js';
import { handleWebClipperExtract } from './shared/webClipper.js';
import { handleWebBrowseRequest } from './shared/webBrowserHelper.js';
import { handleWebSearch } from './shared/webSearchProxy.js';
import { handleTtsRequest } from './shared/ttsProxy.js';
import { handleTranslateRequest } from './shared/translateProxy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const RUNTIME_LABEL = 'local-dev-proxy';

async function nodeDnsSafetyCheck(hostname: string) {
  try {
    const records = await dnsLookup(hostname, { all: true });
    if (!records || records.length === 0) {
      return {
        ok: false,
        code: 'DNS_NO_RECORDS',
        message: '无法解析目标网站域名，请检查网址是否正确。',
        detail: hostname,
      };
    }
    for (const rec of records) {
      const blocked =
        rec.family === 4
          ? isPrivateOrReservedIpv4(rec.address)
          : isPrivateOrReservedIpv6(rec.address);
      if (blocked) {
        return {
          ok: false,
          code: 'PRIVATE_DNS_RESOLVED',
          message: '目标域名解析到内网、回环或云元数据地址，已安全拦截。',
          detail: `${hostname} -> private address`,
        };
      }
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      code: 'DNS_LOOKUP_FAILED',
      message: '目标网站域名解析失败，请检查网址是否可公开访问。',
      detail: hostname,
    };
  }
}

async function bridgeWebHandler(
  req: ExpressRequest,
  res: ExpressResponse,
  handler: (request: Request, runtimeLabel: string) => Promise<Response>,
) {
  try {
    const requestUrl = new URL(req.originalUrl, 'http://localhost:3000');
    const hasBody =
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.body !== undefined &&
      req.body !== null;

    const headers: Record<string, string> = {
      accept: req.get('accept') || 'application/json',
    };
    let bodyPayload: string | undefined;
    if (hasBody) {
      headers['content-type'] = 'application/json';
      bodyPayload =
        typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }

    const webRequest = new Request(requestUrl.toString(), {
      method: req.method,
      headers,
      body: bodyPayload,
    });

    const webResponse = await handler(webRequest, RUNTIME_LABEL);
    res.status(webResponse.status);
    webResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const ct = (webResponse.headers.get('content-type') || '').toLowerCase();
    if (ct.startsWith('audio/') || ct.includes('octet-stream')) {
      const buf = Buffer.from(await webResponse.arrayBuffer());
      res.send(buf);
    } else {
      const bodyText = await webResponse.text();
      res.send(bodyText);
    }
  } catch (err) {
    res.status(500).json({
      ok: false,
      stage: 'functions_runtime',
      error: {
        code: 'LOCAL_BRIDGE_ERROR',
        message: '本地接口代理处理请求时发生异常。',
        detail: err instanceof Error ? err.message : String(err),
        upstreamStatus: null,
      },
      meta: {
        durationMs: 0,
        timestamp: new Date().toISOString(),
      },
    });
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  // Same-origin API endpoints matching Cloudflare Pages Functions paths
  app.all('/api/health', (req, res) => {
    void bridgeWebHandler(req, res, handleHealthRequest);
  });

  app.all('/api/wikisource/search', (req, res) => {
    void bridgeWebHandler(req, res, handleWikisourceSearch);
  });

  app.all('/api/wikisource/book', (req, res) => {
    void bridgeWebHandler(req, res, handleWikisourceBook);
  });

  app.all('/api/wikisource/page', (req, res) => {
    void bridgeWebHandler(req, res, handleWikisourcePage);
  });

  app.all('/api/nlc/search', (req, res) => {
    void bridgeWebHandler(req, res, handleNlcSearch);
  });

  app.all('/api/nlc/detail', (req, res) => {
    void bridgeWebHandler(req, res, handleNlcDetail);
  });

  app.all('/api/openlibrary/search', (req, res) => {
    void bridgeWebHandler(req, res, handleOpenLibrarySearch);
  });

  app.all('/api/openlibrary/work', (req, res) => {
    void bridgeWebHandler(req, res, handleOpenLibraryWork);
  });

  app.all('/api/clipper/extract', (req, res) => {
    void bridgeWebHandler(req, res, (webReq, runtime) =>
      handleWebClipperExtract(webReq, runtime, {
        dnsCheck: nodeDnsSafetyCheck,
      }),
    );
  });

  app.all('/api/web/browse', (req, res) => {
    void bridgeWebHandler(req, res, (webReq, runtime) =>
      handleWebBrowseRequest(webReq, runtime, {
        dnsCheck: nodeDnsSafetyCheck,
      }),
    );
  });

  app.all('/api/search/web', (req, res) => {
    void bridgeWebHandler(req, res, handleWebSearch);
  });

  app.all('/api/tts', (req, res) => {
    void bridgeWebHandler(req, res, (webReq) =>
      handleTtsRequest(webReq, process.env),
    );
  });

  app.all('/api/translate', (req, res) => {
    void bridgeWebHandler(req, res, (webReq) =>
      handleTranslateRequest(webReq, process.env),
    );
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
