import express from 'express';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const RUNTIME_LABEL = 'local-dev-proxy';

async function bridgeWebHandler(
  req: ExpressRequest,
  res: ExpressResponse,
  handler: (request: Request, runtimeLabel: string) => Promise<Response>,
) {
  try {
    const requestUrl = new URL(req.originalUrl, 'http://localhost:3000');
    const webRequest = new Request(requestUrl.toString(), {
      method: req.method,
      headers: {
        accept: req.get('accept') || 'application/json',
      },
    });

    const webResponse = await handler(webRequest, RUNTIME_LABEL);
    res.status(webResponse.status);
    webResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const bodyText = await webResponse.text();
    res.send(bodyText);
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
