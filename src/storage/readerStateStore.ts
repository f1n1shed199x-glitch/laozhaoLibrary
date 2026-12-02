export type ReaderTheme = 'sepia' | 'white' | 'green' | 'dark';
export type ReaderFontFamily = 'mono' | 'serif' | 'sans';
export type ReaderMode = 'scroll' | 'paged';
export type TtsProvider = 'azure' | 'browser' | 'openai';
export type TranslateEngine = 'google' | 'ai';
export type TranslateTargetLang = 'zh-CN' | 'zh-TW' | 'en' | 'ja';

export interface ReaderPreferences {
  theme: ReaderTheme;
  fontFamily: ReaderFontFamily;
  fontSize: number; // 12 - 28 px, default 15
  lineHeight: number; // 1.4 - 2.4, default 1.85
  pageWidth: number; // 520 - 1080 px, default 740
  readingMode: ReaderMode;
  ttsProvider: TtsProvider;
  ttsVoice: string;
  ttsRate: number; // 0.75 - 2.0
  translateEngine: TranslateEngine;
  translateTarget: TranslateTargetLang;
}

export interface BookReadingProgress {
  bookId: string;
  chapterId: string;
  chapterOrder: number;
  chapterTitle: string;
  paragraphIndex: number;
  pageIndex: number;
  updatedAt: string;
}

export interface BookBookmark {
  id: string;
  bookId: string;
  chapterId: string;
  chapterOrder: number;
  chapterTitle: string;
  paragraphIndex: number;
  excerpt: string;
  createdAt: string;
}

const PREFS_KEY = 'pdl_reader_preferences_v1';
const PROGRESS_KEY = 'pdl_reader_progress_v1';
const BOOKMARKS_KEY = 'pdl_reader_bookmarks_v1';
const TRANSLATE_CACHE_KEY = 'pdl_reader_translate_cache_v1';
const MAX_TRANSLATION_CACHE = 400;

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = {
  theme: 'sepia',
  fontFamily: 'mono',
  fontSize: 15,
  lineHeight: 1.85,
  pageWidth: 740,
  readingMode: 'scroll',
  ttsProvider: 'browser',
  ttsVoice: '',
  ttsRate: 1.0,
  translateEngine: 'google',
  translateTarget: 'zh-CN',
};

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function loadReaderPreferences(): ReaderPreferences {
  const stored = safeReadJson<Partial<ReaderPreferences>>(PREFS_KEY, {});
  return {
    theme:
      stored.theme === 'sepia' ||
      stored.theme === 'white' ||
      stored.theme === 'green' ||
      stored.theme === 'dark'
        ? stored.theme
        : DEFAULT_READER_PREFERENCES.theme,
    fontFamily:
      stored.fontFamily === 'mono' ||
      stored.fontFamily === 'serif' ||
      stored.fontFamily === 'sans'
        ? stored.fontFamily
        : DEFAULT_READER_PREFERENCES.fontFamily,
    fontSize: clamp(
      Number(stored.fontSize ?? DEFAULT_READER_PREFERENCES.fontSize),
      12,
      28,
      DEFAULT_READER_PREFERENCES.fontSize,
    ),
    lineHeight: clamp(
      Number(stored.lineHeight ?? DEFAULT_READER_PREFERENCES.lineHeight),
      1.4,
      2.4,
      DEFAULT_READER_PREFERENCES.lineHeight,
    ),
    pageWidth: clamp(
      Number(stored.pageWidth ?? DEFAULT_READER_PREFERENCES.pageWidth),
      520,
      1080,
      DEFAULT_READER_PREFERENCES.pageWidth,
    ),
    readingMode:
      stored.readingMode === 'paged' || stored.readingMode === 'scroll'
        ? stored.readingMode
        : DEFAULT_READER_PREFERENCES.readingMode,
    ttsProvider:
      stored.ttsProvider === 'azure' ||
      stored.ttsProvider === 'browser' ||
      stored.ttsProvider === 'openai'
        ? stored.ttsProvider
        : DEFAULT_READER_PREFERENCES.ttsProvider,
    ttsVoice:
      typeof stored.ttsVoice === 'string' && stored.ttsVoice.trim()
        ? stored.ttsVoice.trim()
        : DEFAULT_READER_PREFERENCES.ttsVoice,
    ttsRate: clamp(
      Number(stored.ttsRate ?? DEFAULT_READER_PREFERENCES.ttsRate),
      0.75,
      2.0,
      DEFAULT_READER_PREFERENCES.ttsRate,
    ),
    translateEngine:
      stored.translateEngine === 'ai' || stored.translateEngine === 'google'
        ? stored.translateEngine
        : DEFAULT_READER_PREFERENCES.translateEngine,
    translateTarget:
      stored.translateTarget === 'zh-CN' ||
      stored.translateTarget === 'zh-TW' ||
      stored.translateTarget === 'en' ||
      stored.translateTarget === 'ja'
        ? stored.translateTarget
        : DEFAULT_READER_PREFERENCES.translateTarget,
  };
}

export function saveReaderPreferences(prefs: ReaderPreferences): void {
  safeWriteJson(PREFS_KEY, prefs);
}

export function loadBookReadingProgress(bookId: string): BookReadingProgress | null {
  const all = safeReadJson<Record<string, BookReadingProgress>>(PROGRESS_KEY, {});
  return all[bookId] || null;
}

export function loadAllReadingProgress(): Record<string, BookReadingProgress> {
  return safeReadJson<Record<string, BookReadingProgress>>(PROGRESS_KEY, {});
}

export function saveBookReadingProgress(progress: BookReadingProgress): void {
  const all = safeReadJson<Record<string, BookReadingProgress>>(PROGRESS_KEY, {});
  all[progress.bookId] = progress;
  safeWriteJson(PROGRESS_KEY, all);
}

export function clearBookReadingProgress(bookId: string): void {
  const all = safeReadJson<Record<string, BookReadingProgress>>(PROGRESS_KEY, {});
  if (bookId in all) {
    delete all[bookId];
    safeWriteJson(PROGRESS_KEY, all);
  }
}

export function loadBookBookmarks(bookId: string): BookBookmark[] {
  const all = safeReadJson<Record<string, BookBookmark[]>>(BOOKMARKS_KEY, {});
  return Array.isArray(all[bookId]) ? all[bookId] : [];
}

export function addBookBookmark(
  bookmark: Omit<BookBookmark, 'id' | 'createdAt'>,
): BookBookmark[] {
  const all = safeReadJson<Record<string, BookBookmark[]>>(BOOKMARKS_KEY, {});
  const existing = Array.isArray(all[bookmark.bookId]) ? all[bookmark.bookId] : [];
  const nextItem: BookBookmark = {
    ...bookmark,
    id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
  };
  const nextList = [nextItem, ...existing].slice(0, 120);
  all[bookmark.bookId] = nextList;
  safeWriteJson(BOOKMARKS_KEY, all);
  return nextList;
}

export function removeBookBookmark(bookId: string, bookmarkId: string): BookBookmark[] {
  const all = safeReadJson<Record<string, BookBookmark[]>>(BOOKMARKS_KEY, {});
  const existing = Array.isArray(all[bookId]) ? all[bookId] : [];
  const nextList = existing.filter((item) => item.id !== bookmarkId);
  all[bookId] = nextList;
  safeWriteJson(BOOKMARKS_KEY, all);
  return nextList;
}

interface TranslationCacheEntry {
  text: string;
  ts: number;
}

function hashTextKey(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(36)}_${input.length}`;
}

export function makeTranslationCacheKey(
  engine: TranslateEngine,
  targetLang: TranslateTargetLang,
  sourceText: string,
): string {
  return `${engine}:${targetLang}:${hashTextKey(sourceText.trim())}`;
}

export function getCachedTranslation(key: string): string | null {
  const cache = safeReadJson<Record<string, TranslationCacheEntry>>(
    TRANSLATE_CACHE_KEY,
    {},
  );
  const entry = cache[key];
  return entry?.text || null;
}

export function setCachedTranslation(key: string, translatedText: string): void {
  const cache = safeReadJson<Record<string, TranslationCacheEntry>>(
    TRANSLATE_CACHE_KEY,
    {},
  );
  cache[key] = { text: translatedText, ts: Date.now() };
  const keys = Object.keys(cache);
  if (keys.length > MAX_TRANSLATION_CACHE) {
    keys
      .sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0))
      .slice(0, keys.length - MAX_TRANSLATION_CACHE)
      .forEach((oldKey) => {
        delete cache[oldKey];
      });
  }
  safeWriteJson(TRANSLATE_CACHE_KEY, cache);
}
