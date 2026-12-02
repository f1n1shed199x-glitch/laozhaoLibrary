import { DurableObject } from 'cloudflare:workers';
import puppeteer, { type Browser, type Page } from '@cloudflare/puppeteer';
import { sanitizeErrorMessage, validatePublicTargetUrl } from './security';
import type {
  BrowserActionPayload,
  Env,
  SanitizedStorageSummary,
  SessionErrorEvent,
  SessionTelemetry,
  ViewportSnapshot,
} from './types';

const VIEWPORT_WIDTH = 1280;
const VIEWPORT_HEIGHT = 800;
const FREE_DAILY_QUOTA_MS = 10 * 60 * 1000; // Cloudflare Workers Free: 10 min/day
const PAID_HOURLY_USD = 0.09; // Cloudflare Workers Paid: $0.09 / browser hour
const MIN_KEEP_ALIVE_MS = 60_000;
const MAX_KEEP_ALIVE_MS = 1_200_000; // Cloudflare Browser Run max keep_alive: 20 minutes

interface PersistedMeta {
  cfSessionId: string | null;
  sessionCreatedAt: string | null;
  lastActivityAt: string | null;
  keepAliveMs: number;
  cumulativeRunMs: number;
  coldStartMs: number | null;
  launchCount: number;
  reconnectCount: number;
  actionCount: number;
  pageLoadCount: number;
  pageLoadFailures: number;
  unexpectedDrops: number;
  recentErrors: SessionErrorEvent[];
}

interface StoredCookieRecord {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

interface StoredStateSnapshot {
  savedAt: string;
  origin: string | null;
  cookies: StoredCookieRecord[];
  localStorage: Record<string, string>;
}

const KEY_META = 'meta';
const KEY_SNAPSHOT = 'state_snapshot';

function defaultMeta(defaultKeepAliveMs: number): PersistedMeta {
  return {
    cfSessionId: null,
    sessionCreatedAt: null,
    lastActivityAt: null,
    keepAliveMs: defaultKeepAliveMs,
    cumulativeRunMs: 0,
    coldStartMs: null,
    launchCount: 0,
    reconnectCount: 0,
    actionCount: 0,
    pageLoadCount: 0,
    pageLoadFailures: 0,
    unexpectedDrops: 0,
    recentErrors: [],
  };
}

function clampKeepAlive(raw: unknown, fallbackMs: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallbackMs;
  return Math.max(MIN_KEEP_ALIVE_MS, Math.min(MAX_KEEP_ALIVE_MS, Math.round(n)));
}

function arrayBufferToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Isolated Per-User Browser Session Durable Object
 * - One Durable Object instance per authenticated user's signed session ID
 * - Holds the Cloudflare Browser Run session handle, auto-release alarm, and
 *   optional server-side-only Cookie/LocalStorage snapshot (NEVER sent to frontend)
 */
export class BrowserSessionDO extends DurableObject<Env> {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private activeSegmentStartMs: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private getDefaultKeepAliveMs(): number {
    return clampKeepAlive(this.env.DEFAULT_KEEP_ALIVE_MS, 600_000);
  }

  private getMaxSessionLifetimeMs(): number {
    const parsed = Number(this.env.MAX_SESSION_LIFETIME_MS);
    return Number.isFinite(parsed) && parsed >= 120_000 ? parsed : 2_100_000;
  }

  private async loadMeta(): Promise<PersistedMeta> {
    const stored = await this.ctx.storage.get<PersistedMeta>(KEY_META);
    return stored || defaultMeta(this.getDefaultKeepAliveMs());
  }

  private async saveMeta(meta: PersistedMeta): Promise<void> {
    await this.ctx.storage.put(KEY_META, meta);
  }

  private async recordError(
    meta: PersistedMeta,
    action: string,
    code: string,
    err: unknown,
  ): Promise<void> {
    const event: SessionErrorEvent = {
      timestamp: new Date().toISOString(),
      action,
      code,
      message: sanitizeErrorMessage(err),
    };
    meta.recentErrors = [event, ...meta.recentErrors].slice(0, 20);
    await this.saveMeta(meta);
  }

  private async scheduleCleanupAlarm(meta: PersistedMeta): Promise<void> {
    const now = Date.now();
    const createdMs = meta.sessionCreatedAt
      ? Date.parse(meta.sessionCreatedAt)
      : now;
    const maxDeadline = createdMs + this.getMaxSessionLifetimeMs();
    const idleDeadline = now + meta.keepAliveMs;
    const nextAlarm = Math.min(maxDeadline, idleDeadline);
    await this.ctx.storage.setAlarm(nextAlarm);
  }

  private computeTelemetry(meta: PersistedMeta): SessionTelemetry {
    const now = Date.now();
    const isActive = Boolean(this.browser?.connected || meta.cfSessionId);
    const activeRunMs =
      isActive && meta.sessionCreatedAt
        ? Math.max(0, now - Date.parse(meta.sessionCreatedAt))
        : 0;
    const liveSegmentMs =
      this.activeSegmentStartMs !== null
        ? Math.max(0, now - this.activeSegmentStartMs)
        : 0;
    const totalMs = meta.cumulativeRunMs + liveSegmentMs;
    const lastMs = meta.lastActivityAt ? Date.parse(meta.lastActivityAt) : null;
    const createdMs = meta.sessionCreatedAt
      ? Date.parse(meta.sessionCreatedAt)
      : null;

    let autoReleaseAt: string | null = null;
    if (isActive && lastMs && createdMs) {
      const releaseMs = Math.min(
        lastMs + meta.keepAliveMs,
        createdMs + this.getMaxSessionLifetimeMs(),
      );
      autoReleaseAt = new Date(releaseMs).toISOString();
    }

    return {
      sessionActive: isActive,
      sessionCreatedAt: meta.sessionCreatedAt,
      lastActivityAt: meta.lastActivityAt,
      autoReleaseAt,
      keepAliveMs: meta.keepAliveMs,
      activeRunMs,
      cumulativeRunMs: totalMs,
      coldStartMs: meta.coldStartMs,
      launchCount: meta.launchCount,
      reconnectCount: meta.reconnectCount,
      actionCount: meta.actionCount,
      pageLoadCount: meta.pageLoadCount,
      pageLoadFailures: meta.pageLoadFailures,
      unexpectedDrops: meta.unexpectedDrops,
      freeTierDailyQuotaMs: FREE_DAILY_QUOTA_MS,
      freeTierPercentUsed: Number(
        ((totalMs / FREE_DAILY_QUOTA_MS) * 100).toFixed(1),
      ),
      estimatedPaidCostUsd: Number(
        ((totalMs / 3_600_000) * PAID_HOURLY_USD).toFixed(5),
      ),
      recentErrors: meta.recentErrors,
    };
  }

  /**
   * Ensure a live Puppeteer Browser + Page handle exists for this isolated user session.
   * Re-attaches via puppeteer.connect(env.MYBROWSER, cfSessionId) if the DO evicted memory
   * while the remote Browser Run session is still alive.
   */
  private async ensureActivePage(
    meta: PersistedMeta,
    autoLaunch = false,
  ): Promise<Page> {
    if (this.browser && this.browser.connected && this.page && !this.page.isClosed()) {
      return this.page;
    }

    if (meta.cfSessionId) {
      try {
        const reconnected = await puppeteer.connect(
          this.env.MYBROWSER,
          meta.cfSessionId,
        );
        this.browser = reconnected;
        const pages = await reconnected.pages();
        this.page = pages[0] || (await reconnected.newPage());
        await this.page.setViewport({
          width: VIEWPORT_WIDTH,
          height: VIEWPORT_HEIGHT,
        });
        meta.reconnectCount += 1;
        if (this.activeSegmentStartMs === null) {
          this.activeSegmentStartMs = Date.now();
        }
        await this.saveMeta(meta);
        return this.page;
      } catch (err) {
        meta.unexpectedDrops += 1;
        meta.cfSessionId = null;
        await this.recordError(
          meta,
          'reconnect',
          'SESSION_RECONNECT_FAILED',
          err,
        );
        if (!autoLaunch) {
          throw new Error(
            '云端浏览器会话已超时或断开，请点击「启动云端浏览器会话」重新开启。',
          );
        }
      }
    }

    if (!autoLaunch) {
      throw new Error('当前没有运行中的云端浏览器会话，请先启动会话。');
    }

    const launchStart = Date.now();
    const launched = await puppeteer.launch(this.env.MYBROWSER, {
      keep_alive: meta.keepAliveMs,
    });
    const coldStartMs = Date.now() - launchStart;

    this.browser = launched;
    this.page = await launched.newPage();
    await this.page.setViewport({
      width: VIEWPORT_WIDTH,
      height: VIEWPORT_HEIGHT,
    });

    const nowIso = new Date().toISOString();
    meta.cfSessionId = launched.sessionId();
    meta.sessionCreatedAt = nowIso;
    meta.lastActivityAt = nowIso;
    meta.coldStartMs = coldStartMs;
    meta.launchCount += 1;
    this.activeSegmentStartMs = Date.now();
    await this.saveMeta(meta);
    await this.scheduleCleanupAlarm(meta);
    return this.page;
  }

  private async inspectSanitizedStorage(
    page: Page | null,
  ): Promise<SanitizedStorageSummary> {
    const saved = await this.ctx.storage.get<StoredStateSnapshot>(KEY_SNAPSHOT);
    if (!page || page.isClosed()) {
      return {
        cookieCount: 0,
        cookieDomains: [],
        hasHttpOnlyCookies: false,
        localStorageCount: 0,
        localStorageKeys: [],
        origin: null,
        hasSavedSnapshot: Boolean(saved),
        savedSnapshotAt: saved?.savedAt || null,
        savedSnapshotCookieCount: saved?.cookies.length || 0,
        savedSnapshotLocalStorageCount: saved
          ? Object.keys(saved.localStorage).length
          : 0,
      };
    }

    let cookieCount = 0;
    let cookieDomains: string[] = [];
    let hasHttpOnlyCookies = false;
    try {
      const cookies = await page.cookies();
      cookieCount = cookies.length;
      hasHttpOnlyCookies = cookies.some((c) => Boolean(c.httpOnly));
      cookieDomains = Array.from(
        new Set(cookies.map((c) => c.domain).filter(Boolean)),
      ).slice(0, 12);
    } catch {
      // Ignore on about:blank
    }

    let origin: string | null = null;
    let localStorageKeys: string[] = [];
    try {
      const info = await page.evaluate(() => {
        try {
          const keys: string[] = [];
          for (let i = 0; i < window.localStorage.length && i < 20; i += 1) {
            const k = window.localStorage.key(i);
            if (k) keys.push(k);
          }
          return {
            origin: window.location.origin,
            count: window.localStorage.length,
            keys,
          };
        } catch {
          return { origin: null, count: 0, keys: [] };
        }
      });
      origin = info.origin && info.origin !== 'null' ? info.origin : null;
      localStorageKeys = info.keys;
      return {
        cookieCount,
        cookieDomains,
        hasHttpOnlyCookies,
        localStorageCount: info.count,
        localStorageKeys,
        origin,
        hasSavedSnapshot: Boolean(saved),
        savedSnapshotAt: saved?.savedAt || null,
        savedSnapshotCookieCount: saved?.cookies.length || 0,
        savedSnapshotLocalStorageCount: saved
          ? Object.keys(saved.localStorage).length
          : 0,
      };
    } catch {
      return {
        cookieCount,
        cookieDomains,
        hasHttpOnlyCookies,
        localStorageCount: 0,
        localStorageKeys: [],
        origin: null,
        hasSavedSnapshot: Boolean(saved),
        savedSnapshotAt: saved?.savedAt || null,
        savedSnapshotCookieCount: saved?.cookies.length || 0,
        savedSnapshotLocalStorageCount: saved
          ? Object.keys(saved.localStorage).length
          : 0,
      };
    }
  }

  private async captureViewport(
    page: Page,
    meta: PersistedMeta,
  ): Promise<ViewportSnapshot> {
    const start = Date.now();
    const rawBuffer = await page.screenshot({
      type: 'jpeg',
      quality: 78,
      fullPage: false,
    });
    const bytes =
      rawBuffer instanceof Uint8Array
        ? rawBuffer
        : new Uint8Array(rawBuffer as ArrayBuffer);
    const screenshotDataUrl = `data:image/jpeg;base64,${arrayBufferToBase64(bytes)}`;

    const pageInfo = await page
      .evaluate(() => {
        const bodyText = (document.body?.innerText || '').slice(0, 1500);
        const hasChallenge =
          /verify you are human|captcha|cloudflare.*turnstile|人机验证|请完成安全验证/i.test(
            bodyText,
          );
        const hasPaywallOrLogin =
          /sign in to continue|log in to read|订阅后阅读|登录后继续/i.test(
            bodyText,
          );
        return {
          title: document.title || '未命名网页',
          scrollY: Math.round(window.scrollY || 0),
          scrollHeight: Math.round(
            document.documentElement?.scrollHeight || 800,
          ),
          jsDetected: true,
          notice: hasChallenge
            ? '检测到目标网站启用了验证码或人机校验；本原型遵循安全策略，不会尝试自动绕过验证码。'
            : hasPaywallOrLogin
              ? '检测到目标网站提示登录或权限验证，请使用合法自有账号测试，本原型不绕过访问控制。'
              : null,
        };
      })
      .catch(() => ({
        title: '页面渲染中',
        scrollY: 0,
        scrollHeight: VIEWPORT_HEIGHT,
        jsDetected: false,
        notice: null,
      }));

    const storage = await this.inspectSanitizedStorage(page);
    meta.lastActivityAt = new Date().toISOString();
    await this.saveMeta(meta);
    await this.scheduleCleanupAlarm(meta);

    return {
      url: page.url(),
      title: pageInfo.title,
      viewportWidth: VIEWPORT_WIDTH,
      viewportHeight: VIEWPORT_HEIGHT,
      scrollY: pageInfo.scrollY,
      scrollHeight: pageInfo.scrollHeight,
      screenshotDataUrl,
      screenshotBytes: bytes.byteLength,
      captureDurationMs: Date.now() - start,
      jsDetected: pageInfo.jsDetected,
      notice: pageInfo.notice,
      storage,
      telemetry: this.computeTelemetry(meta),
    };
  }

  private async closeBrowserCleanly(reason: string): Promise<SessionTelemetry> {
    const meta = await this.loadMeta();
    const now = Date.now();
    if (this.activeSegmentStartMs !== null) {
      meta.cumulativeRunMs += Math.max(0, now - this.activeSegmentStartMs);
      this.activeSegmentStartMs = null;
    }

    if (this.browser) {
      try {
        await this.browser.close();
      } catch {
        // Ignore if already terminated upstream
      }
      this.browser = null;
      this.page = null;
    } else if (meta.cfSessionId) {
      try {
        const b = await puppeteer.connect(this.env.MYBROWSER, meta.cfSessionId);
        await b.close();
      } catch {
        // Already closed on Cloudflare edge
      }
    }

    meta.cfSessionId = null;
    meta.sessionCreatedAt = null;
    meta.lastActivityAt = new Date().toISOString();
    if (reason !== 'manual_close') {
      meta.recentErrors = [
        {
          timestamp: new Date().toISOString(),
          action: 'auto_release',
          code: reason.toUpperCase(),
          message: '已触发服务端定时释放机制，自动关闭云端浏览器以防止费用泄漏。',
        },
        ...meta.recentErrors,
      ].slice(0, 20);
    }
    await this.saveMeta(meta);
    await this.ctx.storage.deleteAlarm();
    return this.computeTelemetry(meta);
  }

  /**
   * Guaranteed server-side idle / lifetime timeout cleanup alarm.
   */
  async alarm(): Promise<void> {
    await this.closeBrowserCleanly('idle_or_max_timeout');
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
      });

    try {
      if (url.pathname === '/telemetry' && request.method === 'GET') {
        const meta = await this.loadMeta();
        const storage = await this.inspectSanitizedStorage(this.page);
        return json({
          ok: true,
          telemetry: this.computeTelemetry(meta),
          storage,
        });
      }

      if (url.pathname === '/start' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          keepAliveMs?: number;
          restoreSnapshot?: boolean;
          initialUrl?: string;
        };
        const meta = await this.loadMeta();
        meta.keepAliveMs = clampKeepAlive(
          body.keepAliveMs,
          this.getDefaultKeepAliveMs(),
        );
        await this.saveMeta(meta);

        const page = await this.ensureActivePage(meta, true);

        let restoredSummary: { cookiesRestored: number; localStorageRestored: number } | null =
          null;
        if (body.restoreSnapshot) {
          restoredSummary = await this.restoreSnapshotIntoPage(page);
        }

        if (body.initialUrl) {
          const checked = validatePublicTargetUrl(body.initialUrl);
          if (!checked.ok) {
            return json(
              { ok: false, error: { code: checked.code, message: checked.message } },
              400,
            );
          }
          await page.goto(checked.url, {
            waitUntil: 'domcontentloaded',
            timeout: 25_000,
          });
          meta.pageLoadCount += 1;
          if (body.restoreSnapshot) {
            // Re-apply localStorage once the target origin is loaded
            await this.restoreLocalStorageForCurrentOrigin(page);
            await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
          }
        }

        const snapshot = await this.captureViewport(page, meta);
        return json({ ok: true, snapshot, restoredSummary });
      }

      if (url.pathname === '/navigate' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { url?: string };
        const checked = validatePublicTargetUrl(body.url || '');
        if (!checked.ok) {
          return json(
            { ok: false, error: { code: checked.code, message: checked.message } },
            400,
          );
        }

        const meta = await this.loadMeta();
        const page = await this.ensureActivePage(meta, false);
        try {
          await page.goto(checked.url, {
            waitUntil: 'domcontentloaded',
            timeout: 25_000,
          });
          meta.pageLoadCount += 1;
          meta.actionCount += 1;
          const snapshot = await this.captureViewport(page, meta);
          return json({ ok: true, snapshot });
        } catch (err) {
          meta.pageLoadFailures += 1;
          await this.recordError(meta, 'navigate', 'PAGE_LOAD_FAILED', err);
          return json(
            {
              ok: false,
              error: {
                code: 'PAGE_LOAD_FAILED',
                message: `打开页面失败：${sanitizeErrorMessage(err)}`,
              },
              telemetry: this.computeTelemetry(meta),
            },
            502,
          );
        }
      }

      if (url.pathname === '/action' && request.method === 'POST') {
        const action = (await request.json().catch(() => null)) as
          | BrowserActionPayload
          | null;
        if (!action || typeof action.type !== 'string') {
          return json(
            { ok: false, error: { code: 'INVALID_ACTION', message: '无效的交互指令。' } },
            400,
          );
        }

        const meta = await this.loadMeta();
        const page = await this.ensureActivePage(meta, false);

        try {
          if (action.type === 'click') {
            const x = Math.max(0, Math.min(VIEWPORT_WIDTH, Math.round(action.x)));
            const y = Math.max(0, Math.min(VIEWPORT_HEIGHT, Math.round(action.y)));
            await page.mouse.click(x, y);
            await new Promise((r) => setTimeout(r, 600));
          } else if (action.type === 'type') {
            const text = String(action.text || '').slice(0, 500);
            // Never log `text` anywhere (especially when sensitive === true for passwords)
            await page.keyboard.type(text, { delay: 20 });
            if (action.pressEnter) {
              await page.keyboard.press('Enter');
              await new Promise((r) => setTimeout(r, 900));
            }
          } else if (action.type === 'press') {
            const allowedKeys = new Set([
              'Enter',
              'Tab',
              'Backspace',
              'Escape',
              'PageDown',
              'PageUp',
            ]);
            if (!allowedKeys.has(action.key)) {
              return json(
                { ok: false, error: { code: 'DISALLOWED_KEY', message: '不支持该按键指令。' } },
                400,
              );
            }
            await page.keyboard.press(action.key);
            await new Promise((r) => setTimeout(r, 500));
          } else if (action.type === 'scroll') {
            const deltaY = Math.max(-2400, Math.min(2400, Math.round(action.deltaY)));
            await page.evaluate((dy) => window.scrollBy(0, dy), deltaY);
            await new Promise((r) => setTimeout(r, 250));
          } else if (action.type === 'back') {
            await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
          } else if (action.type === 'forward') {
            await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
          } else if (action.type === 'reload') {
            await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
          }

          meta.actionCount += 1;
          const snapshot = await this.captureViewport(page, meta);
          return json({ ok: true, snapshot });
        } catch (err) {
          // Redact any sensitive text if action was typing
          const safeActionLabel =
            action.type === 'type' && action.sensitive
              ? 'type(sensitive_redacted)'
              : action.type;
          await this.recordError(meta, safeActionLabel, 'ACTION_FAILED', err);
          return json(
            {
              ok: false,
              error: {
                code: 'ACTION_FAILED',
                message: `执行页面交互失败：${sanitizeErrorMessage(err)}`,
              },
              telemetry: this.computeTelemetry(meta),
            },
            502,
          );
        }
      }

      if (url.pathname === '/state' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          action?: 'inspect' | 'save-snapshot' | 'restore-snapshot' | 'clear-snapshot';
        };
        const meta = await this.loadMeta();

        if (body.action === 'clear-snapshot') {
          await this.ctx.storage.delete(KEY_SNAPSHOT);
          const storage = await this.inspectSanitizedStorage(this.page);
          return json({ ok: true, storage, telemetry: this.computeTelemetry(meta) });
        }

        const page = await this.ensureActivePage(meta, false);

        if (body.action === 'save-snapshot') {
          const cookies = await page.cookies();
          const lsData = await page
            .evaluate(() => {
              const out: Record<string, string> = {};
              try {
                for (let i = 0; i < window.localStorage.length && i < 100; i += 1) {
                  const k = window.localStorage.key(i);
                  if (k) {
                    const v = window.localStorage.getItem(k);
                    if (v !== null && v.length <= 16_384) {
                      out[k] = v;
                    }
                  }
                }
                return { origin: window.location.origin, entries: out };
              } catch {
                return { origin: null, entries: {} };
              }
            })
            .catch(() => ({ origin: null, entries: {} }));

          const snapshotRecord: StoredStateSnapshot = {
            savedAt: new Date().toISOString(),
            origin:
              lsData.origin && lsData.origin !== 'null' ? lsData.origin : null,
            cookies: cookies.map((c) => ({
              name: c.name,
              value: c.value,
              domain: c.domain,
              path: c.path,
              expires: c.expires,
              httpOnly: c.httpOnly,
              secure: c.secure,
              sameSite: c.sameSite as 'Strict' | 'Lax' | 'None' | undefined,
            })),
            localStorage: lsData.entries,
          };

          await this.ctx.storage.put(KEY_SNAPSHOT, snapshotRecord);
          const storage = await this.inspectSanitizedStorage(page);
          return json({ ok: true, storage, telemetry: this.computeTelemetry(meta) });
        }

        if (body.action === 'restore-snapshot') {
          const restored = await this.restoreSnapshotIntoPage(page);
          await this.restoreLocalStorageForCurrentOrigin(page);
          if (page.url() && page.url() !== 'about:blank') {
            await page
              .reload({ waitUntil: 'domcontentloaded', timeout: 20_000 })
              .catch(() => {});
          }
          const snapshot = await this.captureViewport(page, meta);
          return json({ ok: true, restored, snapshot });
        }

        const storage = await this.inspectSanitizedStorage(page);
        return json({ ok: true, storage, telemetry: this.computeTelemetry(meta) });
      }

      if (url.pathname === '/close' && request.method === 'POST') {
        const telemetry = await this.closeBrowserCleanly('manual_close');
        const storage = await this.inspectSanitizedStorage(null);
        return json({ ok: true, telemetry, storage });
      }

      return json(
        { ok: false, error: { code: 'NOT_FOUND', message: '未知会话接口路径。' } },
        404,
      );
    } catch (err) {
      return json(
        {
          ok: false,
          error: {
            code: 'DO_RUNTIME_ERROR',
            message: sanitizeErrorMessage(err),
          },
        },
        500,
      );
    }
  }

  private async restoreSnapshotIntoPage(
    page: Page,
  ): Promise<{ cookiesRestored: number; localStorageRestored: number }> {
    const saved = await this.ctx.storage.get<StoredStateSnapshot>(KEY_SNAPSHOT);
    if (!saved) {
      return { cookiesRestored: 0, localStorageRestored: 0 };
    }
    let cookiesRestored = 0;
    if (saved.cookies.length > 0) {
      try {
        await page.setCookie(...saved.cookies);
        cookiesRestored = saved.cookies.length;
      } catch {
        // Fallback: restore individually skipping invalid expired cookies
        for (const c of saved.cookies) {
          try {
            await page.setCookie(c);
            cookiesRestored += 1;
          } catch {
            // Skip invalid cookie
          }
        }
      }
    }
    return {
      cookiesRestored,
      localStorageRestored: Object.keys(saved.localStorage).length,
    };
  }

  private async restoreLocalStorageForCurrentOrigin(page: Page): Promise<void> {
    const saved = await this.ctx.storage.get<StoredStateSnapshot>(KEY_SNAPSHOT);
    if (!saved || !saved.origin) return;
    const entries = Object.entries(saved.localStorage);
    if (entries.length === 0) return;

    await page
      .evaluate(
        (targetOrigin: string, pairs: Array<[string, string]>) => {
          if (window.location.origin !== targetOrigin) return;
          for (const [k, v] of pairs) {
            try {
              window.localStorage.setItem(k, v);
            } catch {
              // Ignore quota errors
            }
          }
        },
        saved.origin,
        entries,
      )
      .catch(() => {});
  }
}
