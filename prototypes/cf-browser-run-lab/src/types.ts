import type { BrowserWorker } from '@cloudflare/puppeteer';

export interface Env {
  MYBROWSER: BrowserWorker;
  BROWSER_SESSION_DO: DurableObjectNamespace;
  LAB_ACCESS_KEY?: string;
  SESSION_SIGNING_SECRET?: string;
  DEFAULT_KEEP_ALIVE_MS?: string;
  MAX_SESSION_LIFETIME_MS?: string;
}

export interface SanitizedStorageSummary {
  cookieCount: number;
  cookieDomains: string[];
  hasHttpOnlyCookies: boolean;
  localStorageCount: number;
  localStorageKeys: string[];
  origin: string | null;
  hasSavedSnapshot: boolean;
  savedSnapshotAt: string | null;
  savedSnapshotCookieCount: number;
  savedSnapshotLocalStorageCount: number;
}

export interface SessionErrorEvent {
  timestamp: string;
  action: string;
  code: string;
  message: string;
}

export interface SessionTelemetry {
  sessionActive: boolean;
  sessionCreatedAt: string | null;
  lastActivityAt: string | null;
  autoReleaseAt: string | null;
  keepAliveMs: number;
  activeRunMs: number;
  cumulativeRunMs: number;
  coldStartMs: number | null;
  launchCount: number;
  reconnectCount: number;
  actionCount: number;
  pageLoadCount: number;
  pageLoadFailures: number;
  unexpectedDrops: number;
  freeTierDailyQuotaMs: number;
  freeTierPercentUsed: number;
  estimatedPaidCostUsd: number;
  recentErrors: SessionErrorEvent[];
}

export interface ViewportSnapshot {
  url: string;
  title: string;
  viewportWidth: number;
  viewportHeight: number;
  scrollY: number;
  scrollHeight: number;
  screenshotDataUrl: string;
  screenshotBytes: number;
  captureDurationMs: number;
  jsDetected: boolean;
  notice: string | null;
  storage: SanitizedStorageSummary;
  telemetry: SessionTelemetry;
}

export type BrowserActionPayload =
  | { type: 'click'; x: number; y: number }
  | { type: 'type'; text: string; pressEnter?: boolean; sensitive?: boolean }
  | {
      type: 'press';
      key: 'Enter' | 'Tab' | 'Backspace' | 'Escape' | 'PageDown' | 'PageUp';
    }
  | { type: 'scroll'; deltaY: number }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'snapshot' };
