import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  Languages,
  List,
  Loader2,
  Pause,
  Play,
  Scissors,
  Search,
  Settings2,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  LocalBookRecord,
  LocalChapterMeta,
  LocalChapterRecord,
} from '../library/types';
import {
  CHAPTER_SPLIT_PRESETS,
  decodeTxtBuffer,
  splitTextIntoChapters,
  type ChapterSplitMode,
} from '../library/txtParser';
import {
  getBookChaptersMeta,
  getChapterRecord,
  getOriginalFileRecord,
  makeChapterRecordId,
  saveBookPackage,
} from '../storage/libraryDb';
import {
  addBookBookmark,
  getCachedTranslation,
  loadBookBookmarks,
  loadBookReadingProgress,
  loadReaderPreferences,
  makeTranslationCacheKey,
  removeBookBookmark,
  saveBookReadingProgress,
  saveReaderPreferences,
  setCachedTranslation,
  type BookBookmark,
  type ReaderFontFamily,
  type ReaderMode,
  type ReaderPreferences,
  type ReaderTheme,
  type TranslateEngine,
  type TranslateTargetLang,
  type TtsProvider,
} from '../storage/readerStateStore';
import {
  AZURE_TTS_VOICES,
  OPENAI_TTS_VOICES,
  fetchTranslateStatus,
  fetchTtsStatus,
  synthesizeServerTts,
  translateText,
  type TranslateServerStatus,
  type TtsServerStatus,
} from '../services/readerToolsClient';

interface BookReaderViewProps {
  book: LocalBookRecord;
  onBack: () => void;
  onOpenManage: () => void;
  onBookUpdated: (book: LocalBookRecord) => void;
}

interface ThemePalette {
  id: ReaderTheme;
  label: string;
  swatchBg: string;
  swatchRing: string;
  bgClass: string;
  surfaceClass: string;
  panelClass: string;
  textClass: string;
  mutedClass: string;
  borderClass: string;
  accentBgClass: string;
  highlightParagraphClass: string;
  translationClass: string;
}

const THEME_PALETTES: Record<ReaderTheme, ThemePalette> = {
  sepia: {
    id: 'sepia',
    label: '米白护眼',
    swatchBg: 'bg-[#F6F1E7]',
    swatchRing: 'border-[#C9B99B]',
    bgClass: 'bg-[#F6F1E7]',
    surfaceClass: 'bg-[#EFE8DA]/95',
    panelClass: 'bg-[#FBF8F1]',
    textClass: 'text-[#2C241B]',
    mutedClass: 'text-[#786858]',
    borderClass: 'border-[#E2D8C7]',
    accentBgClass: 'bg-[#2C241B] text-[#FBF8F1]',
    highlightParagraphClass: 'bg-[#E9DEC8]/80 ring-1 ring-[#D4C3A3]',
    translationClass: 'text-[#5C4E3E] border-l-2 border-[#CBB898]',
  },
  white: {
    id: 'white',
    label: '素白',
    swatchBg: 'bg-white',
    swatchRing: 'border-stone-300',
    bgClass: 'bg-white',
    surfaceClass: 'bg-[#FAFAFA]/95',
    panelClass: 'bg-white',
    textClass: 'text-stone-900',
    mutedClass: 'text-stone-500',
    borderClass: 'border-stone-200',
    accentBgClass: 'bg-stone-900 text-white',
    highlightParagraphClass: 'bg-amber-50/90 ring-1 ring-amber-200',
    translationClass: 'text-stone-600 border-l-2 border-stone-300',
  },
  green: {
    id: 'green',
    label: '绿意',
    swatchBg: 'bg-[#E6F0E6]',
    swatchRing: 'border-[#A7C4A7]',
    bgClass: 'bg-[#E6F0E6]',
    surfaceClass: 'bg-[#DCE8DC]/95',
    panelClass: 'bg-[#EFF6EF]',
    textClass: 'text-[#1F2E22]',
    mutedClass: 'text-[#526A56]',
    borderClass: 'border-[#C9DCC9]',
    accentBgClass: 'bg-[#1F3A26] text-[#EFF6EF]',
    highlightParagraphClass: 'bg-[#D3E5D3] ring-1 ring-[#A8C6A8]',
    translationClass: 'text-[#39523E] border-l-2 border-[#9DBD9D]',
  },
  dark: {
    id: 'dark',
    label: '暗夜',
    swatchBg: 'bg-[#18181B]',
    swatchRing: 'border-zinc-600',
    bgClass: 'bg-[#18181B]',
    surfaceClass: 'bg-[#202024]/95',
    panelClass: 'bg-[#232328]',
    textClass: 'text-[#E4E4E7]',
    mutedClass: 'text-[#A1A1AA]',
    borderClass: 'border-[#323238]',
    accentBgClass: 'bg-[#F4F4F5] text-[#18181B]',
    highlightParagraphClass: 'bg-[#2D2D35] ring-1 ring-[#484855]',
    translationClass: 'text-[#B4B4BE] border-l-2 border-[#4B4B57]',
  },
};

const FONT_STACKS: Record<ReaderFontFamily, { label: string; stack: string }> = {
  mono: {
    label: '等宽',
    stack:
      '"JetBrains Mono", "Noto Sans Mono CJK SC", "SFMono-Regular", Menlo, Consolas, "PingFang SC", monospace',
  },
  serif: {
    label: '宋体',
    stack:
      '"Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
  },
  sans: {
    label: '无衬线',
    stack:
      '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
  },
};

const TARGET_LANG_OPTIONS: Array<{ id: TranslateTargetLang; label: string }> = [
  { id: 'zh-CN', label: '简体中文' },
  { id: 'zh-TW', label: '繁體中文' },
  { id: 'en', label: 'English' },
  { id: 'ja', label: '日本語' },
];

type ActiveDrawer = null | 'toc' | 'bookmarks' | 'settings' | 'translate';

interface ReadableParagraph {
  index: number;
  text: string;
  kind: 'heading' | 'paragraph' | 'quote' | 'poem';
}

function extractReadableParagraphs(chapter: LocalChapterRecord | null): ReadableParagraph[] {
  if (!chapter) return [];
  const items: ReadableParagraph[] = [];
  if (Array.isArray(chapter.blocks) && chapter.blocks.length > 0) {
    chapter.blocks.forEach((block) => {
      const text = (block.text || '').trim();
      if (!text) return;
      items.push({
        index: items.length,
        text,
        kind:
          block.type === 'heading'
            ? 'heading'
            : block.type === 'quote'
              ? 'quote'
              : block.type === 'verse'
                ? 'poem'
                : 'paragraph',
      });
    });
  } else if (chapter.plainText) {
    chapter.plainText
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((text) => {
        items.push({ index: items.length, text, kind: 'paragraph' });
      });
  }
  return items;
}

export const BookReaderView: React.FC<BookReaderViewProps> = ({
  book,
  onBack,
  onOpenManage,
  onBookUpdated,
}) => {
  const [prefs, setPrefs] = useState<ReaderPreferences>(() => loadReaderPreferences());
  const theme = THEME_PALETTES[prefs.theme];

  // Chapters & content
  const [chaptersMeta, setChaptersMeta] = useState<LocalChapterMeta[]>([]);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [activeChapter, setActiveChapter] = useState<LocalChapterRecord | null>(null);
  const [loadingChapter, setLoadingChapter] = useState(true);
  const [focusedParagraphIndex, setFocusedParagraphIndex] = useState(0);

  // Panels / Drawers
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>(null);
  const [tocTab, setTocTab] = useState<'list' | 'split'>('list');
  const [tocQuery, setTocQuery] = useState('');

  // Bookmarks
  const [bookmarks, setBookmarks] = useState<BookBookmark[]>(() =>
    loadBookBookmarks(book.id),
  );
  const [bookmarkToast, setBookmarkToast] = useState<string | null>(null);

  // Paged mode geometry
  const pagedViewportRef = useRef<HTMLDivElement | null>(null);
  const pagedColumnsRef = useRef<HTMLDivElement | null>(null);
  const [pageViewportWidth, setPageViewportWidth] = useState(740);
  const [pageIndex, setPageIndex] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const pendingJumpRef = useRef<{ paragraphIndex?: number; toLastPage?: boolean } | null>(
    null,
  );

  // Custom chapter splitter state
  const [splitRawText, setSplitRawText] = useState<string | null>(null);
  const [splitLoadingText, setSplitLoadingText] = useState(false);
  const [splitMode, setSplitMode] = useState<ChapterSplitMode>('regex');
  const [splitPattern, setSplitPattern] = useState(CHAPTER_SPLIT_PRESETS[0].pattern);
  const [splitChunkChars, setSplitChunkChars] = useState(5000);
  const [splitApplying, setSplitApplying] = useState(false);
  const [splitError, setSplitError] = useState<string | null>(null);

  // TTS state
  const [ttsOpen, setTtsOpen] = useState(false);
  const [ttsStatus, setTtsStatus] = useState<TtsServerStatus>({
    azure: false,
    openai: false,
  });
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsLoading, setTtsLoading] = useState(false);
  const [ttsParagraphIndex, setTtsParagraphIndex] = useState<number | null>(null);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsPlayingRef = useRef(false);
  const ttsPrefetchRef = useRef<{ key: string; promise: Promise<Blob> } | null>(null);
  const paragraphRefs = useRef<Record<number, HTMLDivElement | null>>({});

  // Translation state
  const [translateStatus, setTranslateStatus] = useState<TranslateServerStatus>({
    google: true,
    googleOfficial: false,
    ai: false,
  });
  const [bilingualEnabled, setBilingualEnabled] = useState(false);
  const [chapterTranslations, setChapterTranslations] = useState<Record<number, string>>(
    {},
  );
  const [translatingChapter, setTranslatingChapter] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const chapterTranslateAbortRef = useRef<AbortController | null>(null);

  // Selection instant translation
  const [selectedSnippet, setSelectedSnippet] = useState<string>('');
  const [selectionTranslation, setSelectionTranslation] = useState<string | null>(null);
  const [selectionTranslating, setSelectionTranslating] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [copiedSelection, setCopiedSelection] = useState(false);

  const paragraphs = useMemo(
    () => extractReadableParagraphs(activeChapter),
    [activeChapter],
  );

  const updatePrefs = useCallback((patch: Partial<ReaderPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveReaderPreferences(next);
      return next;
    });
  }, []);

  // Load server TTS & Translate availability once
  useEffect(() => {
    let alive = true;
    fetchTtsStatus().then((status) => {
      if (!alive) return;
      setTtsStatus(status);
      // If Azure was previously saved but is not configured yet, default to ready-to-use browser speech
      // while keeping Azure Speech available in the selector for later setup.
      setPrefs((prev) => {
        if (prev.ttsProvider === 'azure' && !status.azure) {
          const next = { ...prev, ttsProvider: 'browser' as TtsProvider, ttsVoice: '' };
          saveReaderPreferences(next);
          return next;
        }
        return prev;
      });
    });
    fetchTranslateStatus().then((status) => {
      if (alive) setTranslateStatus(status);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Load browser Web Speech voices
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const syncVoices = () => {
      const list = window.speechSynthesis.getVoices();
      if (list.length > 0) setBrowserVoices(list);
    };
    syncVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', syncVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', syncVoices);
    };
  }, []);

  // Load chapter list & restore saved progress
  useEffect(() => {
    let cancelled = false;
    setLoadingChapter(true);
    setBookmarks(loadBookBookmarks(book.id));

    getBookChaptersMeta(book.id)
      .then((list) => {
        if (cancelled) return;
        setChaptersMeta(list);
        const saved = loadBookReadingProgress(book.id);
        const matched = saved
          ? list.find((ch) => ch.id === saved.chapterId && ch.loaded)
          : null;
        const firstLoaded = list.find((ch) => ch.loaded) || list[0] || null;
        const target = matched || firstLoaded;
        if (target) {
          setActiveChapterId(target.id);
          if (matched && saved) {
            setFocusedParagraphIndex(saved.paragraphIndex || 0);
            setPageIndex(saved.pageIndex || 0);
            pendingJumpRef.current = { paragraphIndex: saved.paragraphIndex || 0 };
          } else {
            setFocusedParagraphIndex(0);
            setPageIndex(0);
          }
        } else {
          setActiveChapterId(null);
          setActiveChapter(null);
          setLoadingChapter(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadingChapter(false);
      });

    return () => {
      cancelled = true;
    };
  }, [book.id, book.chapterCount, book.updatedAt]);

  // Load active chapter content
  useEffect(() => {
    if (!activeChapterId) return;
    let cancelled = false;
    setLoadingChapter(true);
    setChapterTranslations({});
    setTranslateError(null);
    setSelectedSnippet('');
    setSelectionTranslation(null);

    getChapterRecord(activeChapterId)
      .then((rec) => {
        if (cancelled) return;
        setActiveChapter(rec);
        setLoadingChapter(false);
      })
      .catch(() => {
        if (!cancelled) {
          setActiveChapter(null);
          setLoadingChapter(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeChapterId]);

  // Scroll to restored/jumped paragraph in scroll mode
  useEffect(() => {
    if (loadingChapter || !activeChapter) return;
    const pending = pendingJumpRef.current;
    if (!pending) return;

    if (prefs.readingMode === 'scroll' && typeof pending.paragraphIndex === 'number') {
      const idx = pending.paragraphIndex;
      pendingJumpRef.current = null;
      requestAnimationFrame(() => {
        const el = paragraphRefs.current[idx];
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          window.scrollTo({ top: 0 });
        }
      });
    }
  }, [loadingChapter, activeChapter, prefs.readingMode]);

  // Save reading progress
  useEffect(() => {
    if (!activeChapter) return;
    saveBookReadingProgress({
      bookId: book.id,
      chapterId: activeChapter.id,
      chapterOrder: activeChapter.order,
      chapterTitle: activeChapter.title,
      paragraphIndex: focusedParagraphIndex,
      pageIndex,
      updatedAt: new Date().toISOString(),
    });
  }, [book.id, activeChapter, focusedParagraphIndex, pageIndex]);

  // Measure paged viewport width & total pages
  const PAGE_GAP = 48;

  const recalcPagedMetrics = useCallback(() => {
    if (prefs.readingMode !== 'paged') return;
    const viewport = pagedViewportRef.current;
    const columns = pagedColumnsRef.current;
    if (!viewport || !columns) return;

    const width = Math.max(280, Math.floor(viewport.clientWidth));
    setPageViewportWidth(width);

    requestAnimationFrame(() => {
      if (!pagedColumnsRef.current) return;
      const stride = width + PAGE_GAP;
      const rawScrollWidth = pagedColumnsRef.current.scrollWidth;
      const count = Math.max(1, Math.round((rawScrollWidth + PAGE_GAP) / stride));
      setTotalPages(count);

      if (pendingJumpRef.current?.toLastPage) {
        pendingJumpRef.current = null;
        setPageIndex(count - 1);
      } else {
        setPageIndex((prev) => Math.min(prev, count - 1));
      }
    });
  }, [prefs.readingMode]);

  useEffect(() => {
    if (prefs.readingMode !== 'paged') return;
    recalcPagedMetrics();
    const viewport = pagedViewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => recalcPagedMetrics());
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [
    prefs.readingMode,
    prefs.fontSize,
    prefs.lineHeight,
    prefs.pageWidth,
    prefs.fontFamily,
    activeChapter?.id,
    bilingualEnabled,
    Object.keys(chapterTranslations).length,
    recalcPagedMetrics,
  ]);

  // Chapter navigation helpers
  const activeChapterIndex = useMemo(
    () => chaptersMeta.findIndex((c) => c.id === activeChapterId),
    [chaptersMeta, activeChapterId],
  );

  const prevChapterMeta =
    activeChapterIndex > 0 ? chaptersMeta[activeChapterIndex - 1] : null;
  const nextChapterMeta =
    activeChapterIndex >= 0 && activeChapterIndex < chaptersMeta.length - 1
      ? chaptersMeta[activeChapterIndex + 1]
      : null;

  const stopTts = useCallback(() => {
    ttsPlayingRef.current = false;
    setTtsPlaying(false);
    setTtsLoading(false);
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    ttsPrefetchRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const exitTts = useCallback(() => {
    stopTts();
    setTtsParagraphIndex(null);
    setTtsError(null);
    setTtsOpen(false);
  }, [stopTts]);

  useEffect(() => () => stopTts(), [stopTts]);

  const navigateToChapter = useCallback(
    (
      chapterId: string,
      opts?: { paragraphIndex?: number; toLastPage?: boolean; keepTts?: boolean },
    ) => {
      if (!opts?.keepTts) {
        stopTts();
        setTtsParagraphIndex(null);
      }
      pendingJumpRef.current = {
        paragraphIndex: opts?.paragraphIndex ?? 0,
        toLastPage: opts?.toLastPage,
      };
      setFocusedParagraphIndex(opts?.paragraphIndex ?? 0);
      setPageIndex(0);
      setActiveChapterId(chapterId);
      if (prefs.readingMode === 'scroll' && !opts?.paragraphIndex) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [prefs.readingMode, stopTts],
  );

  const goPrevPage = useCallback(() => {
    if (pageIndex > 0) {
      setPageIndex((p) => p - 1);
    } else if (prevChapterMeta?.loaded) {
      navigateToChapter(prevChapterMeta.id, { toLastPage: true });
    }
  }, [pageIndex, prevChapterMeta, navigateToChapter]);

  const goNextPage = useCallback(() => {
    if (pageIndex < totalPages - 1) {
      setPageIndex((p) => p + 1);
    } else if (nextChapterMeta?.loaded) {
      navigateToChapter(nextChapterMeta.id);
    }
  }, [pageIndex, totalPages, nextChapterMeta, navigateToChapter]);

  // Keyboard navigation in paged mode
  useEffect(() => {
    if (prefs.readingMode !== 'paged' || activeDrawer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        goNextPage();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        goPrevPage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [prefs.readingMode, activeDrawer, goNextPage, goPrevPage]);

  // Touch swipe handlers for paged mode
  const handlePagedTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handlePagedTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (dx < 0) goNextPage();
      else goPrevPage();
    }
  };

  // ---------------- TTS Playback ----------------
  const speakParagraphAt = useCallback(
    async (index: number) => {
      if (index < 0 || index >= paragraphs.length) {
        // Auto-advance to next chapter if available
        if (nextChapterMeta?.loaded && ttsPlayingRef.current) {
          navigateToChapter(nextChapterMeta.id, { keepTts: true });
          setTtsParagraphIndex(0);
          return;
        }
        stopTts();
        return;
      }

      const targetText = paragraphs[index].text.trim();
      if (!targetText) {
        speakParagraphAt(index + 1);
        return;
      }

      setTtsError(null);
      setTtsParagraphIndex(index);
      setFocusedParagraphIndex(index);

      if (prefs.readingMode === 'scroll') {
        const el = paragraphRefs.current[index];
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }

      // Browser Native Web Speech API
      if (prefs.ttsProvider === 'browser') {
        if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
          setTtsError('当前浏览器不支持原生朗读接口。');
          stopTts();
          return;
        }
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(targetText);
        utter.rate = prefs.ttsRate;
        const looksChinese = /[\u4e00-\u9fff]/.test(targetText);
        const preferredPrefix = looksChinese ? 'zh' : 'en';
        const selectedVoice =
          browserVoices.find((v) => v.name === prefs.ttsVoice) ||
          browserVoices.find((v) =>
            v.lang.toLowerCase().startsWith(preferredPrefix),
          ) ||
          browserVoices[0];
        if (selectedVoice) {
          utter.voice = selectedVoice;
          utter.lang = selectedVoice.lang;
        } else {
          utter.lang = looksChinese ? 'zh-CN' : 'en-US';
        }
        utter.onend = () => {
          if (ttsPlayingRef.current) {
            speakParagraphAt(index + 1);
          }
        };
        utter.onerror = (ev) => {
          if (ev.error === 'interrupted' || ev.error === 'canceled') return;
          setTtsError('浏览器朗读中断，请重试或切换其他语音引擎。');
          stopTts();
        };
        setTtsLoading(false);
        window.speechSynthesis.speak(utter);
        return;
      }

      // Server-side Azure or OpenAI TTS
      ttsAbortRef.current?.abort();
      const controller = new AbortController();
      ttsAbortRef.current = controller;
      setTtsLoading(true);

      const provider: 'azure' | 'openai' =
        prefs.ttsProvider === 'openai' ? 'openai' : 'azure';
      const voice =
        provider === 'azure'
          ? AZURE_TTS_VOICES.some((v) => v.id === prefs.ttsVoice)
            ? prefs.ttsVoice
            : AZURE_TTS_VOICES[0].id
          : OPENAI_TTS_VOICES.some((v) => v.id === prefs.ttsVoice)
            ? prefs.ttsVoice
            : OPENAI_TTS_VOICES[0].id;

      const cacheKey = `${provider}:${voice}:${prefs.ttsRate}:${index}:${targetText.slice(0, 40)}`;

      try {
        let blob: Blob;
        if (ttsPrefetchRef.current?.key === cacheKey) {
          blob = await ttsPrefetchRef.current.promise;
          ttsPrefetchRef.current = null;
        } else {
          blob = await synthesizeServerTts({
            provider,
            text: targetText,
            voice,
            rate: prefs.ttsRate,
            signal: controller.signal,
          });
        }

        if (!ttsPlayingRef.current || controller.signal.aborted) return;

        // Prefetch next paragraph for gapless listening
        const nextPara = paragraphs[index + 1];
        if (nextPara?.text?.trim()) {
          const nextKey = `${provider}:${voice}:${prefs.ttsRate}:${index + 1}:${nextPara.text.trim().slice(0, 40)}`;
          ttsPrefetchRef.current = {
            key: nextKey,
            promise: synthesizeServerTts({
              provider,
              text: nextPara.text.trim(),
              voice,
              rate: prefs.ttsRate,
            }).catch(() => new Blob()),
          };
        }

        if (audioUrlRef.current) {
          URL.revokeObjectURL(audioUrlRef.current);
        }
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;

        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const audio = audioRef.current;
        audio.src = url;
        audio.onended = () => {
          if (ttsPlayingRef.current) {
            speakParagraphAt(index + 1);
          }
        };
        audio.onerror = () => {
          if (ttsPlayingRef.current) {
            setTtsError('音频播放失败，请重试。');
            stopTts();
          }
        };
        setTtsLoading(false);
        await audio.play();
      } catch (err) {
        if (controller.signal.aborted) return;
        setTtsLoading(false);
        const msg =
          err instanceof Error ? err.message : '语音合成失败，请稍后重试。';
        setTtsError(msg);
        stopTts();
      }
    },
    [
      paragraphs,
      nextChapterMeta,
      navigateToChapter,
      stopTts,
      prefs.readingMode,
      prefs.ttsProvider,
      prefs.ttsRate,
      prefs.ttsVoice,
      browserVoices,
    ],
  );

  // Resume TTS automatically after auto-advancing to next chapter
  useEffect(() => {
    if (
      !loadingChapter &&
      ttsPlayingRef.current &&
      ttsParagraphIndex === 0 &&
      paragraphs.length > 0 &&
      !ttsLoading
    ) {
      speakParagraphAt(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChapter?.id, loadingChapter]);

  const handleToggleTtsPlay = () => {
    if (ttsPlaying) {
      stopTts();
      return;
    }
    if (paragraphs.length === 0) return;
    setTtsOpen(true);
    ttsPlayingRef.current = true;
    setTtsPlaying(true);
    const startIdx =
      ttsParagraphIndex !== null && ttsParagraphIndex < paragraphs.length
        ? ttsParagraphIndex
        : Math.min(focusedParagraphIndex, paragraphs.length - 1);
    speakParagraphAt(Math.max(0, startIdx));
  };

  const handleStepTts = (delta: number) => {
    if (paragraphs.length === 0) return;
    const base = ttsParagraphIndex ?? focusedParagraphIndex;
    const nextIdx = Math.max(0, Math.min(paragraphs.length - 1, base + delta));
    setTtsParagraphIndex(nextIdx);
    setFocusedParagraphIndex(nextIdx);
    if (ttsPlayingRef.current) {
      speakParagraphAt(nextIdx);
    }
  };

  const handleSwitchTtsProvider = (provider: TtsProvider) => {
    const wasPlaying = ttsPlayingRef.current;
    stopTts();
    setTtsError(null);
    let nextVoice = prefs.ttsVoice;
    if (provider === 'azure') {
      nextVoice = AZURE_TTS_VOICES[0].id;
    } else if (provider === 'openai') {
      nextVoice = OPENAI_TTS_VOICES[0].id;
    } else if (provider === 'browser') {
      const zh = browserVoices.find((v) => v.lang.startsWith('zh'));
      nextVoice = zh?.name || browserVoices[0]?.name || '';
    }
    updatePrefs({ ttsProvider: provider, ttsVoice: nextVoice });
    if (wasPlaying) {
      setTimeout(() => {
        ttsPlayingRef.current = true;
        setTtsPlaying(true);
        speakParagraphAt(ttsParagraphIndex ?? focusedParagraphIndex);
      }, 60);
    }
  };

  // ---------------- Bilingual Chapter Translation ----------------
  useEffect(() => {
    chapterTranslateAbortRef.current?.abort();
    if (!bilingualEnabled || !activeChapter || paragraphs.length === 0) {
      setTranslatingChapter(false);
      return;
    }

    const controller = new AbortController();
    chapterTranslateAbortRef.current = controller;
    setTranslatingChapter(true);
    setTranslateError(null);

    const run = async () => {
      const initialMap: Record<number, string> = {};
      const pending: ReadableParagraph[] = [];

      for (const p of paragraphs) {
        const key = makeTranslationCacheKey(
          prefs.translateEngine,
          prefs.translateTarget,
          p.text,
        );
        const cached = getCachedTranslation(key);
        if (cached) {
          initialMap[p.index] = cached;
        } else {
          pending.push(p);
        }
      }

      if (!controller.signal.aborted) {
        setChapterTranslations(initialMap);
      }

      let cursor = 0;
      const worker = async () => {
        while (cursor < pending.length && !controller.signal.aborted) {
          const item = pending[cursor];
          cursor += 1;
          try {
            const result = await translateText({
              text: item.text,
              engine: prefs.translateEngine,
              targetLang: prefs.translateTarget,
              signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            const key = makeTranslationCacheKey(
              prefs.translateEngine,
              prefs.translateTarget,
              item.text,
            );
            setCachedTranslation(key, result.translatedText);
            setChapterTranslations((prev) => ({
              ...prev,
              [item.index]: result.translatedText,
            }));
          } catch (err) {
            if (controller.signal.aborted) return;
            setTranslateError(
              err instanceof Error ? err.message : '部分段落翻译失败',
            );
            controller.abort();
            return;
          }
        }
      };

      const concurrency = prefs.translateEngine === 'ai' ? 2 : 2;
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      if (!controller.signal.aborted) {
        setTranslatingChapter(false);
      }
    };

    run();
    return () => {
      controller.abort();
    };
  }, [
    bilingualEnabled,
    activeChapter?.id,
    paragraphs,
    prefs.translateEngine,
    prefs.translateTarget,
  ]);

  // Selection translation handler
  const handleReaderMouseUp = () => {
    if (typeof window === 'undefined') return;
    const sel = window.getSelection()?.toString().trim() || '';
    if (sel.length >= 2 && sel.length <= 1500) {
      setSelectedSnippet(sel);
      setSelectionTranslation(null);
      setSelectionError(null);
      setCopiedSelection(false);
    }
  };

  const handleTranslateSelection = async () => {
    if (!selectedSnippet) return;
    setSelectionTranslating(true);
    setSelectionError(null);
    const key = makeTranslationCacheKey(
      prefs.translateEngine,
      prefs.translateTarget,
      selectedSnippet,
    );
    const cached = getCachedTranslation(key);
    if (cached) {
      setSelectionTranslation(cached);
      setSelectionTranslating(false);
      return;
    }
    try {
      const res = await translateText({
        text: selectedSnippet,
        engine: prefs.translateEngine,
        targetLang: prefs.translateTarget,
      });
      setCachedTranslation(key, res.translatedText);
      setSelectionTranslation(res.translatedText);
    } catch (err) {
      setSelectionError(err instanceof Error ? err.message : '翻译失败');
    } finally {
      setSelectionTranslating(false);
    }
  };

  // ---------------- Bookmarks ----------------
  const handleAddBookmark = () => {
    if (!activeChapter) return;
    const p = paragraphs[focusedParagraphIndex] || paragraphs[0];
    const excerpt = (p?.text || activeChapter.title).slice(0, 72);
    const updated = addBookBookmark({
      bookId: book.id,
      chapterId: activeChapter.id,
      chapterOrder: activeChapter.order,
      chapterTitle: activeChapter.title,
      paragraphIndex: focusedParagraphIndex,
      excerpt,
    });
    setBookmarks(updated);
    setBookmarkToast('已加入书签');
    setTimeout(() => setBookmarkToast(null), 1800);
  };

  const handleDeleteBookmark = (bookmarkId: string) => {
    setBookmarks(removeBookBookmark(book.id, bookmarkId));
  };

  // ---------------- Custom Chapter Re-Splitting ----------------
  const loadFullTextForSplit = useCallback(async () => {
    if (splitRawText !== null || splitLoadingText) return;
    setSplitLoadingText(true);
    setSplitError(null);
    try {
      if (book.format === 'txt' && book.hasOriginalFile) {
        const fileRec = await getOriginalFileRecord(book.id);
        if (fileRec?.blob) {
          const buf = await fileRec.blob.arrayBuffer();
          const decoded = decodeTxtBuffer(buf);
          setSplitRawText(decoded.text);
          setSplitLoadingText(false);
          return;
        }
      }
      const chunks: string[] = [];
      for (const meta of chaptersMeta) {
        if (!meta.loaded) continue;
        const rec = await getChapterRecord(meta.id);
        if (!rec) continue;
        const titleLine = rec.title?.trim();
        const body = rec.plainText?.trim();
        if (titleLine && body && !body.startsWith(titleLine)) {
          chunks.push(`${titleLine}\n${body}`);
        } else if (body) {
          chunks.push(body);
        }
      }
      setSplitRawText(chunks.join('\n\n'));
    } catch (err) {
      setSplitError(err instanceof Error ? err.message : '读取原书全文失败');
    } finally {
      setSplitLoadingText(false);
    }
  }, [book.id, book.format, book.hasOriginalFile, chaptersMeta, splitRawText, splitLoadingText]);

  useEffect(() => {
    if (activeDrawer === 'toc' && tocTab === 'split') {
      loadFullTextForSplit();
    }
  }, [activeDrawer, tocTab, loadFullTextForSplit]);

  const splitPreview = useMemo(() => {
    if (!splitRawText) return { chapters: [], error: null as string | null };
    try {
      const chapters = splitTextIntoChapters(splitRawText, book.title, {
        mode: splitMode,
        customPattern: splitPattern,
        chunkChars: splitChunkChars,
      });
      return { chapters, error: null as string | null };
    } catch (err) {
      return {
        chapters: [],
        error: err instanceof Error ? err.message : '切分规则无效',
      };
    }
  }, [splitRawText, book.title, splitMode, splitPattern, splitChunkChars]);

  const handleApplyCustomSplit = async () => {
    if (splitPreview.error || splitPreview.chapters.length === 0) return;
    setSplitApplying(true);
    setSplitError(null);
    stopTts();
    try {
      const now = new Date().toISOString();
      const chapterRecords: LocalChapterRecord[] = splitPreview.chapters.map((ch) => ({
        id: makeChapterRecordId(book.id, ch.order),
        bookId: book.id,
        order: ch.order,
        title: ch.title,
        pageTitle: null,
        sourceUrl: null,
        loaded: true,
        charCount: ch.charCount,
        blockCount: ch.blocks.length,
        blocks: ch.blocks,
        plainText: ch.plainText,
        updatedAt: now,
      }));

      const updatedBook = await saveBookPackage({
        book,
        chapters: chapterRecords,
      });

      const refreshedMeta = await getBookChaptersMeta(book.id);
      setChaptersMeta(refreshedMeta);
      onBookUpdated(updatedBook);

      if (refreshedMeta[0]) {
        navigateToChapter(refreshedMeta[0].id);
      }
      setTocTab('list');
      setActiveDrawer(null);
    } catch (err) {
      setSplitError(err instanceof Error ? err.message : '保存新目录失败');
    } finally {
      setSplitApplying(false);
    }
  };

  const filteredToc = useMemo(() => {
    const q = tocQuery.trim().toLowerCase();
    if (!q) return chaptersMeta;
    return chaptersMeta.filter((ch) => ch.title.toLowerCase().includes(q));
  }, [chaptersMeta, tocQuery]);

  const toggleDrawer = (drawer: ActiveDrawer) => {
    setActiveDrawer((prev) => (prev === drawer ? null : drawer));
  };

  // ---------------- Render Paragraph Helper ----------------
  const renderParagraphBlock = (p: ReadableParagraph) => {
    const isTtsActive =
      (ttsOpen || ttsPlaying) && ttsParagraphIndex === p.index;
    const isFocused = focusedParagraphIndex === p.index && !isTtsActive;
    const translated = bilingualEnabled ? chapterTranslations[p.index] : undefined;

    return (
      <div
        key={p.index}
        ref={(el) => {
          paragraphRefs.current[p.index] = el;
        }}
        onClick={() => {
          setFocusedParagraphIndex(p.index);
          if (ttsPlayingRef.current) {
            speakParagraphAt(p.index);
          }
        }}
        className={`rounded-lg px-2 py-1 transition-colors cursor-text ${
          isTtsActive
            ? theme.highlightParagraphClass
            : isFocused && ttsOpen
              ? 'ring-1 ring-current/15'
              : ''
        }`}
      >
        <p
          className={
            p.kind === 'heading'
              ? 'font-semibold mt-4 mb-2'
              : p.kind === 'quote'
                ? 'italic pl-3 border-l-2 border-current/25 my-2'
                : p.kind === 'poem'
                  ? 'whitespace-pre-line text-center my-2'
                  : 'indent-[2em] mb-3'
          }
        >
          {p.text}
        </p>

        {bilingualEnabled && (
          <div
            className={`pl-3 mb-3 text-[0.9em] leading-relaxed ${theme.translationClass}`}
          >
            {translated ? (
              <span>{translated}</span>
            ) : translatingChapter ? (
              <span className="opacity-55 text-xs">翻译中…</span>
            ) : null}
          </div>
        )}
      </div>
    );
  };

  const pageStride = pageViewportWidth + PAGE_GAP;

  return (
    <div
      className={`min-h-screen flex flex-col transition-colors duration-200 ${theme.bgClass} ${theme.textClass}`}
    >
      {/* Slim Sticky Top Bar */}
      <header
        className={`sticky top-0 z-30 h-13 border-b backdrop-blur-md ${theme.surfaceClass} ${theme.borderClass}`}
      >
        <div className="max-w-6xl mx-auto h-full px-3 sm:px-5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                stopTts();
                onBack();
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-sm font-medium hover:bg-black/5 dark:hover:bg-white/10 transition-colors shrink-0`}
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">书架</span>
            </button>

            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{book.title}</div>
              {activeChapter && (
                <div className={`text-[11px] truncate ${theme.mutedClass}`}>
                  {activeChapter.title}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => toggleDrawer('toc')}
              title="目录与自定义切分"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                activeDrawer === 'toc' ? theme.accentBgClass : 'hover:bg-black/5'
              }`}
            >
              <List className="w-4 h-4" />
              <span className="hidden md:inline">目录</span>
            </button>

            <button
              type="button"
              onClick={() => toggleDrawer('bookmarks')}
              title="书签"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                activeDrawer === 'bookmarks' ? theme.accentBgClass : 'hover:bg-black/5'
              }`}
            >
              <Bookmark className="w-4 h-4" />
              <span className="hidden md:inline">书签</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (ttsOpen || ttsPlaying) {
                  exitTts();
                } else {
                  setTtsOpen(true);
                  setActiveDrawer(null);
                }
              }}
              title={ttsOpen || ttsPlaying ? '退出听书' : '语音听书'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                ttsOpen || ttsPlaying ? theme.accentBgClass : 'hover:bg-black/5'
              }`}
            >
              <Volume2 className="w-4 h-4" />
              <span className="hidden md:inline">听书</span>
            </button>

            <button
              type="button"
              onClick={() => toggleDrawer('translate')}
              title="翻译设置"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                activeDrawer === 'translate' || bilingualEnabled
                  ? theme.accentBgClass
                  : 'hover:bg-black/5'
              }`}
            >
              <Languages className="w-4 h-4" />
              <span className="hidden md:inline">翻译</span>
            </button>

            <button
              type="button"
              onClick={() => toggleDrawer('settings')}
              title="视觉与排版"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                activeDrawer === 'settings' ? theme.accentBgClass : 'hover:bg-black/5'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span className="hidden md:inline">排版</span>
            </button>

            <button
              type="button"
              onClick={() => {
                stopTts();
                onOpenManage();
              }}
              title="书籍信息与管理"
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium hover:bg-black/5 transition-colors"
            >
              <Settings2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Bookmark toast */}
      {bookmarkToast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-full text-xs font-medium bg-stone-900 text-white shadow-lg">
          {bookmarkToast}
        </div>
      )}

      {/* ---------------- Reading Canvas ---------------- */}
      <main
        className="flex-1 flex flex-col items-center w-full px-4 sm:px-6"
        onMouseUp={handleReaderMouseUp}
      >
        {loadingChapter ? (
          <div className="flex-1 flex items-center justify-center py-24">
            <Loader2 className="w-6 h-6 animate-spin opacity-60" />
          </div>
        ) : !activeChapter ? (
          <div className="flex-1 flex flex-col items-center justify-center py-24 gap-3 text-center">
            <p className={`text-sm ${theme.mutedClass}`}>当前书籍暂无已加载章节。</p>
            <button
              type="button"
              onClick={onOpenManage}
              className={`px-4 py-2 rounded-lg text-xs font-medium ${theme.accentBgClass}`}
            >
              前往书籍管理
            </button>
          </div>
        ) : prefs.readingMode === 'scroll' ? (
          /* ---------- Vertical Continuous Scroll Mode ---------- */
          <article
            className="w-full py-8 sm:py-12 pb-32"
            style={{
              maxWidth: `${prefs.pageWidth}px`,
              fontFamily: FONT_STACKS[prefs.fontFamily].stack,
              fontSize: `${prefs.fontSize}px`,
              lineHeight: prefs.lineHeight,
            }}
          >
            <div className={`pb-5 mb-7 border-b ${theme.borderClass}`}>
              <div className="flex items-start justify-between gap-3">
                <h1 className="text-[1.35em] font-semibold tracking-tight leading-snug">
                  {activeChapter.title}
                </h1>
                <button
                  type="button"
                  onClick={handleAddBookmark}
                  title="收藏当前位置为书签"
                  className={`p-1.5 rounded-lg shrink-0 hover:bg-black/5 ${theme.mutedClass}`}
                >
                  <BookmarkPlus className="w-4 h-4" />
                </button>
              </div>
              <div className={`mt-1.5 text-xs ${theme.mutedClass}`}>
                第 {activeChapterIndex + 1} / {chaptersMeta.length} 章 ·{' '}
                {activeChapter.charCount.toLocaleString()} 字
              </div>
            </div>

            {translateError && bilingualEnabled && (
              <div className="mb-5 px-3 py-2 rounded-lg text-xs border border-amber-400/50 bg-amber-500/10">
                {translateError}
              </div>
            )}

            <div className="space-y-1">
              {paragraphs.map((p) => renderParagraphBlock(p))}
            </div>

            {/* Bottom Chapter Navigation */}
            <div
              className={`mt-12 pt-6 border-t flex items-center justify-between gap-3 ${theme.borderClass}`}
            >
              <button
                type="button"
                disabled={!prevChapterMeta?.loaded}
                onClick={() =>
                  prevChapterMeta && navigateToChapter(prevChapterMeta.id)
                }
                className={`inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border text-xs font-medium transition-colors disabled:opacity-35 ${theme.borderClass} hover:bg-black/5`}
              >
                <ChevronLeft className="w-4 h-4" />
                上一章
              </button>

              <span className={`text-xs ${theme.mutedClass}`}>
                {activeChapterIndex + 1} / {chaptersMeta.length}
              </span>

              <button
                type="button"
                disabled={!nextChapterMeta?.loaded}
                onClick={() =>
                  nextChapterMeta && navigateToChapter(nextChapterMeta.id)
                }
                className={`inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border text-xs font-medium transition-colors disabled:opacity-35 ${theme.borderClass} hover:bg-black/5`}
              >
                下一章
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </article>
        ) : (
          /* ---------- Horizontal Swipe Paged Mode ---------- */
          <div
            className="w-full flex-1 flex flex-col justify-between py-4 select-text"
            style={{ maxWidth: `${prefs.pageWidth}px` }}
            onTouchStart={handlePagedTouchStart}
            onTouchEnd={handlePagedTouchEnd}
          >
            <div className="relative flex-1 flex items-center">
              {/* Left / Right subtle page-turn edge zones on desktop */}
              <button
                type="button"
                aria-label="上一页"
                onClick={goPrevPage}
                className="hidden sm:flex items-center justify-center fixed left-3 top-1/2 -translate-y-1/2 w-10 h-24 rounded-full opacity-35 hover:opacity-90 hover:bg-black/5 transition-all z-10"
              >
                <ChevronLeft className="w-6 h-6" />
              </button>
              <button
                type="button"
                aria-label="下一页"
                onClick={goNextPage}
                className="hidden sm:flex items-center justify-center fixed right-3 top-1/2 -translate-y-1/2 w-10 h-24 rounded-full opacity-35 hover:opacity-90 hover:bg-black/5 transition-all z-10"
              >
                <ChevronRight className="w-6 h-6" />
              </button>

              {/* Clipped multi-column viewport */}
              <div
                ref={pagedViewportRef}
                className="w-full overflow-hidden"
                style={{ height: 'calc(100vh - 152px)' }}
              >
                <div
                  ref={pagedColumnsRef}
                  className="h-full transition-transform duration-300 ease-out"
                  style={{
                    columnWidth: `${pageViewportWidth}px`,
                    columnGap: `${PAGE_GAP}px`,
                    columnFill: 'auto',
                    transform: `translateX(-${pageIndex * pageStride}px)`,
                    fontFamily: FONT_STACKS[prefs.fontFamily].stack,
                    fontSize: `${prefs.fontSize}px`,
                    lineHeight: prefs.lineHeight,
                  }}
                >
                  <h1 className="text-[1.25em] font-semibold mb-4 leading-snug">
                    {activeChapter.title}
                  </h1>
                  {paragraphs.map((p) => renderParagraphBlock(p))}
                </div>
              </div>
            </div>

            {/* Paged Footer Controls */}
            <div
              className={`pt-3 mt-2 border-t flex items-center justify-between text-xs ${theme.borderClass} ${theme.mutedClass}`}
            >
              <button
                type="button"
                onClick={goPrevPage}
                disabled={pageIndex === 0 && !prevChapterMeta?.loaded}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-black/5 disabled:opacity-35"
              >
                <ChevronLeft className="w-4 h-4" />
                上一页
              </button>

              <div className="flex items-center gap-3">
                <span>
                  第 {pageIndex + 1} / {totalPages} 页
                </span>
                <span className="opacity-40">·</span>
                <span>
                  第 {activeChapterIndex + 1} / {chaptersMeta.length} 章
                </span>
                <button
                  type="button"
                  onClick={handleAddBookmark}
                  title="添加书签"
                  className="p-1 rounded hover:bg-black/5"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                </button>
              </div>

              <button
                type="button"
                onClick={goNextPage}
                disabled={pageIndex >= totalPages - 1 && !nextChapterMeta?.loaded}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-black/5 disabled:opacity-35"
              >
                下一页
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </main>

      {/* ---------------- Selection Instant Translation Bar ---------------- */}
      {selectedSnippet && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-40 w-[min(92vw,540px)]">
          <div
            className={`rounded-2xl border shadow-xl p-3.5 ${theme.panelClass} ${theme.borderClass}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className={`text-xs line-clamp-2 ${theme.mutedClass}`}>
                “{selectedSnippet}”
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedSnippet('');
                  setSelectionTranslation(null);
                  setSelectionError(null);
                }}
                className="p-1 rounded hover:bg-black/5 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {selectionTranslation ? (
              <div className="mt-2.5 pt-2.5 border-t border-current/10">
                <p className="text-sm leading-relaxed">{selectionTranslation}</p>
                <div className="mt-2 flex items-center justify-between">
                  <span className={`text-[11px] ${theme.mutedClass}`}>
                    {prefs.translateEngine === 'ai' ? 'AI 精译' : '快速翻译'} →{' '}
                    {
                      TARGET_LANG_OPTIONS.find((l) => l.id === prefs.translateTarget)
                        ?.label
                    }
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(selectionTranslation);
                      setCopiedSelection(true);
                      setTimeout(() => setCopiedSelection(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded hover:bg-black/5"
                  >
                    {copiedSelection ? (
                      <>
                        <Check className="w-3.5 h-3.5" /> 已复制
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> 复制译文
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-2.5 flex items-center justify-between gap-2">
                {selectionError ? (
                  <span className="text-xs text-red-600">{selectionError}</span>
                ) : (
                  <span className={`text-[11px] ${theme.mutedClass}`}>
                    目标语言：
                    {
                      TARGET_LANG_OPTIONS.find((l) => l.id === prefs.translateTarget)
                        ?.label
                    }
                  </span>
                )}
                <button
                  type="button"
                  disabled={selectionTranslating}
                  onClick={handleTranslateSelection}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${theme.accentBgClass} disabled:opacity-50`}
                >
                  {selectionTranslating ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Languages className="w-3.5 h-3.5" />
                  )}
                  翻译选中
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------------- Floating TTS Control Bar ---------------- */}
      {ttsOpen && (
        <div className="fixed bottom-3 inset-x-0 z-40 px-3 sm:px-4 pointer-events-none">
          <div
            className={`pointer-events-auto mx-auto w-full max-w-[740px] rounded-2xl border shadow-xl px-3.5 py-3 space-y-2.5 overflow-hidden ${theme.panelClass} ${theme.borderClass}`}
          >
            {/* Row 1: Transport & Close */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleStepTts(-1)}
                  title="上一段"
                  className="p-1.5 sm:p-2 rounded-lg hover:bg-black/5 shrink-0"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleToggleTtsPlay}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl text-xs font-medium shrink-0 ${theme.accentBgClass}`}
                >
                  {ttsLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : ttsPlaying ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4" />
                  )}
                  {ttsPlaying ? '暂停' : '朗读'}
                </button>
                <button
                  type="button"
                  onClick={exitTts}
                  title="停止并退出朗读"
                  className="p-1.5 sm:p-2 rounded-lg hover:bg-black/5 shrink-0"
                >
                  <Square className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleStepTts(1)}
                  title="下一段"
                  className="p-1.5 sm:p-2 rounded-lg hover:bg-black/5 shrink-0"
                >
                  <SkipForward className="w-4 h-4" />
                </button>
                <span className={`text-xs ml-1 whitespace-nowrap tabular-nums ${theme.mutedClass}`}>
                  第 {(ttsParagraphIndex ?? focusedParagraphIndex) + 1} /{' '}
                  {Math.max(1, paragraphs.length)} 段
                </span>
              </div>

              <button
                type="button"
                onClick={exitTts}
                title="关闭听书栏"
                className="p-1.5 rounded-lg hover:bg-black/5 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Row 2: Engine, Voice, Speed (responsive, never overflows) */}
            <div className="grid grid-cols-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto] gap-2">
              <select
                value={prefs.ttsProvider}
                onChange={(e) =>
                  handleSwitchTtsProvider(e.target.value as TtsProvider)
                }
                className={`col-span-2 sm:col-span-1 w-full min-w-0 text-xs rounded-lg border px-2 py-1.5 bg-transparent truncate ${theme.borderClass}`}
              >
                <option value="browser">浏览器原生语音（免配置）</option>
                <option value="azure">
                  Azure 神经语音{ttsStatus.azure ? '' : '（待配置）'}
                </option>
                <option value="openai">
                  OpenAI 兼容 TTS{ttsStatus.openai ? '' : '（待配置）'}
                </option>
              </select>

              <select
                value={prefs.ttsVoice}
                onChange={(e) => updatePrefs({ ttsVoice: e.target.value })}
                className={`w-full min-w-0 text-xs rounded-lg border px-2 py-1.5 bg-transparent truncate ${theme.borderClass}`}
              >
                {prefs.ttsProvider === 'azure' &&
                  AZURE_TTS_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                {prefs.ttsProvider === 'openai' &&
                  OPENAI_TTS_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                {prefs.ttsProvider === 'browser' && (
                  <>
                    <option value="">自动匹配中/英文语音</option>
                    {browserVoices.map((v) => (
                      <option key={`${v.name}-${v.lang}`} value={v.name}>
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </>
                )}
              </select>

              <select
                value={String(prefs.ttsRate)}
                onChange={(e) =>
                  updatePrefs({ ttsRate: Number(e.target.value) })
                }
                className={`w-full sm:w-auto min-w-0 text-xs rounded-lg border px-2 py-1.5 bg-transparent ${theme.borderClass}`}
              >
                {[0.75, 0.9, 1.0, 1.15, 1.3, 1.5, 1.75, 2.0].map((r) => (
                  <option key={r} value={String(r)}>
                    {r.toFixed(2).replace(/\.00$/, '.0')}x
                  </option>
                ))}
              </select>
            </div>

            {ttsError && (
              <div className="text-xs px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-between gap-2">
                <span>{ttsError}</span>
                {prefs.ttsProvider !== 'browser' && (
                  <button
                    type="button"
                    onClick={() => handleSwitchTtsProvider('browser')}
                    className="underline font-medium shrink-0"
                  >
                    切换浏览器免费语音
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------------- Side Drawers & Floating Settings Panels ---------------- */}
      {activeDrawer && (
        <div
          className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[1px]"
          onClick={() => setActiveDrawer(null)}
        >
          {/* Drawer: Typography & Visual Settings */}
          {activeDrawer === 'settings' && (
            <div
              onClick={(e) => e.stopPropagation()}
              className={`absolute right-3 sm:right-6 top-16 w-[min(92vw,360px)] rounded-2xl border shadow-2xl p-5 space-y-5 ${theme.panelClass} ${theme.borderClass}`}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">视觉与排版</h2>
                <button
                  type="button"
                  onClick={() => setActiveDrawer(null)}
                  className="p-1 rounded-lg hover:bg-black/5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Theme */}
              <div className="space-y-2">
                <div className={`text-xs font-medium ${theme.mutedClass}`}>配色主题</div>
                <div className="grid grid-cols-4 gap-2">
                  {(Object.keys(THEME_PALETTES) as ReaderTheme[]).map((tid) => {
                    const p = THEME_PALETTES[tid];
                    const active = prefs.theme === tid;
                    return (
                      <button
                        key={tid}
                        type="button"
                        onClick={() => updatePrefs({ theme: tid })}
                        className={`flex flex-col items-center gap-1.5 p-2 rounded-xl border text-[11px] transition-all ${
                          active
                            ? 'border-current font-semibold ring-1 ring-current/30'
                            : `${theme.borderClass} opacity-80 hover:opacity-100`
                        }`}
                      >
                        <span
                          className={`w-6 h-6 rounded-full border ${p.swatchBg} ${p.swatchRing}`}
                        />
                        <span>{p.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Font family */}
              <div className="space-y-2">
                <div className={`text-xs font-medium ${theme.mutedClass}`}>字体</div>
                <div className="grid grid-cols-3 gap-2">
                  {(['mono', 'serif', 'sans'] as ReaderFontFamily[]).map((fid) => (
                    <button
                      key={fid}
                      type="button"
                      onClick={() => updatePrefs({ fontFamily: fid })}
                      style={{ fontFamily: FONT_STACKS[fid].stack }}
                      className={`py-2 rounded-xl border text-xs transition-colors ${
                        prefs.fontFamily === fid
                          ? theme.accentBgClass
                          : `${theme.borderClass} hover:bg-black/5`
                      }`}
                    >
                      {FONT_STACKS[fid].label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Reading mode */}
              <div className="space-y-2">
                <div className={`text-xs font-medium ${theme.mutedClass}`}>翻页方式</div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'scroll', label: '上下连续滚动' },
                      { id: 'paged', label: '滑动翻页' },
                    ] as Array<{ id: ReaderMode; label: string }>
                  ).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => updatePrefs({ readingMode: mode.id })}
                      className={`py-2 rounded-xl border text-xs transition-colors ${
                        prefs.readingMode === mode.id
                          ? theme.accentBgClass
                          : `${theme.borderClass} hover:bg-black/5`
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Continuous Sliders */}
              <div className="space-y-4 pt-1">
                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className={theme.mutedClass}>字号</span>
                    <span className="font-mono">{prefs.fontSize}px</span>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={28}
                    step={1}
                    value={prefs.fontSize}
                    onChange={(e) =>
                      updatePrefs({ fontSize: Number(e.target.value) })
                    }
                    className="w-full accent-current"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className={theme.mutedClass}>行距</span>
                    <span className="font-mono">{prefs.lineHeight.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={1.4}
                    max={2.4}
                    step={0.05}
                    value={prefs.lineHeight}
                    onChange={(e) =>
                      updatePrefs({ lineHeight: Number(e.target.value) })
                    }
                    className="w-full accent-current"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className={theme.mutedClass}>版心宽度</span>
                    <span className="font-mono">{prefs.pageWidth}px</span>
                  </div>
                  <input
                    type="range"
                    min={520}
                    max={1080}
                    step={10}
                    value={prefs.pageWidth}
                    onChange={(e) =>
                      updatePrefs({ pageWidth: Number(e.target.value) })
                    }
                    className="w-full accent-current"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Drawer: Translation Settings */}
          {activeDrawer === 'translate' && (
            <div
              onClick={(e) => e.stopPropagation()}
              className={`absolute right-3 sm:right-6 top-16 w-[min(92vw,350px)] rounded-2xl border shadow-2xl p-5 space-y-4 ${theme.panelClass} ${theme.borderClass}`}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">阅读翻译</h2>
                <button
                  type="button"
                  onClick={() => setActiveDrawer(null)}
                  className="p-1 rounded-lg hover:bg-black/5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Bilingual toggle */}
              <div
                className={`flex items-center justify-between p-3 rounded-xl border ${theme.borderClass}`}
              >
                <div>
                  <div className="text-xs font-medium">整章双语对照</div>
                  <div className={`text-[11px] mt-0.5 ${theme.mutedClass}`}>
                    译文自动缓存在本地，重复翻看零消耗
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setBilingualEnabled((v) => !v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    bilingualEnabled
                      ? theme.accentBgClass
                      : `border ${theme.borderClass}`
                  }`}
                >
                  {bilingualEnabled ? '已开启' : '开启'}
                </button>
              </div>

              {/* Engine */}
              <div className="space-y-2">
                <div className={`text-xs font-medium ${theme.mutedClass}`}>翻译引擎</div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'google', label: 'Google 快速翻译' },
                      {
                        id: 'ai',
                        label: translateStatus.ai
                          ? 'AI 文学精译'
                          : 'AI 精译（待配置）',
                      },
                    ] as Array<{ id: TranslateEngine; label: string }>
                  ).map((eng) => (
                    <button
                      key={eng.id}
                      type="button"
                      onClick={() => updatePrefs({ translateEngine: eng.id })}
                      className={`py-2 px-2 rounded-xl border text-xs transition-colors ${
                        prefs.translateEngine === eng.id
                          ? theme.accentBgClass
                          : `${theme.borderClass} hover:bg-black/5`
                      }`}
                    >
                      {eng.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Target language */}
              <div className="space-y-2">
                <div className={`text-xs font-medium ${theme.mutedClass}`}>目标语言</div>
                <div className="grid grid-cols-2 gap-2">
                  {TARGET_LANG_OPTIONS.map((lang) => (
                    <button
                      key={lang.id}
                      type="button"
                      onClick={() => updatePrefs({ translateTarget: lang.id })}
                      className={`py-1.5 rounded-xl border text-xs transition-colors ${
                        prefs.translateTarget === lang.id
                          ? theme.accentBgClass
                          : `${theme.borderClass} hover:bg-black/5`
                      }`}
                    >
                      {lang.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className={`text-[11px] leading-relaxed ${theme.mutedClass}`}>
                直接拖动选中正文任意词句，也会弹出「翻译选中」浮层。
              </div>
            </div>
          )}

          {/* Drawer: Bookmarks */}
          {activeDrawer === 'bookmarks' && (
            <div
              onClick={(e) => e.stopPropagation()}
              className={`absolute right-0 top-0 bottom-0 w-[min(92vw,360px)] border-l shadow-2xl flex flex-col ${theme.panelClass} ${theme.borderClass}`}
            >
              <div
                className={`px-5 py-4 border-b flex items-center justify-between ${theme.borderClass}`}
              >
                <h2 className="text-sm font-semibold">
                  书签（{bookmarks.length}）
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveDrawer(null)}
                  className="p-1 rounded-lg hover:bg-black/5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 border-b border-current/10">
                <button
                  type="button"
                  onClick={handleAddBookmark}
                  className={`w-full inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-medium ${theme.accentBgClass}`}
                >
                  <BookmarkPlus className="w-4 h-4" />
                  保存当前阅读位置为书签
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {bookmarks.length === 0 ? (
                  <div
                    className={`py-12 text-center text-xs ${theme.mutedClass}`}
                  >
                    还没有书签，点击上方按钮即可记录当前章节与段落。
                  </div>
                ) : (
                  bookmarks.map((bm) => (
                    <div
                      key={bm.id}
                      className={`p-3 rounded-xl border flex items-start justify-between gap-2 hover:bg-black/5 transition-colors ${theme.borderClass}`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          navigateToChapter(bm.chapterId, {
                            paragraphIndex: bm.paragraphIndex,
                          });
                          setActiveDrawer(null);
                        }}
                        className="text-left min-w-0 flex-1"
                      >
                        <div className="text-xs font-semibold truncate">
                          {bm.chapterTitle}
                        </div>
                        <div
                          className={`text-xs mt-1 line-clamp-2 leading-relaxed ${theme.mutedClass}`}
                        >
                          {bm.excerpt}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBookmark(bm.id)}
                        title="删除书签"
                        className="p-1 rounded hover:bg-red-500/15 text-red-500/80 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Drawer: TOC + Custom Chapter Splitter */}
          {activeDrawer === 'toc' && (
            <div
              onClick={(e) => e.stopPropagation()}
              className={`absolute left-0 top-0 bottom-0 w-[min(94vw,400px)] border-r shadow-2xl flex flex-col ${theme.panelClass} ${theme.borderClass}`}
            >
              <div
                className={`px-4 py-3.5 border-b flex items-center justify-between gap-2 ${theme.borderClass}`}
              >
                <div className="flex items-center gap-1 p-1 rounded-xl bg-black/5">
                  <button
                    type="button"
                    onClick={() => setTocTab('list')}
                    className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                      tocTab === 'list' ? theme.accentBgClass : ''
                    }`}
                  >
                    目录（{chaptersMeta.length}）
                  </button>
                  <button
                    type="button"
                    onClick={() => setTocTab('split')}
                    className={`inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                      tocTab === 'split' ? theme.accentBgClass : ''
                    }`}
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    自定义切分
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveDrawer(null)}
                  className="p-1 rounded-lg hover:bg-black/5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {tocTab === 'list' ? (
                <>
                  <div className={`p-3 border-b ${theme.borderClass}`}>
                    <div
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border ${theme.borderClass}`}
                    >
                      <Search className={`w-3.5 h-3.5 ${theme.mutedClass}`} />
                      <input
                        type="text"
                        value={tocQuery}
                        onChange={(e) => setTocQuery(e.target.value)}
                        placeholder="筛选章节标题…"
                        className="w-full bg-transparent text-xs outline-none"
                      />
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
                    {filteredToc.map((ch) => {
                      const active = ch.id === activeChapterId;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          disabled={!ch.loaded}
                          onClick={() => {
                            navigateToChapter(ch.id);
                            setActiveDrawer(null);
                          }}
                          className={`w-full text-left px-3 py-2.5 rounded-xl text-xs transition-colors flex items-center justify-between gap-2 disabled:opacity-40 ${
                            active
                              ? `${theme.accentBgClass} font-medium`
                              : 'hover:bg-black/5'
                          }`}
                        >
                          <span className="truncate">{ch.title}</span>
                          {!ch.loaded && (
                            <span className="text-[10px] opacity-60 shrink-0">
                              未下载
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                /* ---------- Custom Chapter Splitter Panel ---------- */
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'auto', label: '智能识别' },
                        { id: 'regex', label: '自定义正则' },
                        { id: 'chars', label: '按字数均分' },
                      ] as Array<{ id: ChapterSplitMode; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSplitMode(m.id)}
                        className={`py-2 rounded-xl border text-xs font-medium transition-colors ${
                          splitMode === m.id
                            ? theme.accentBgClass
                            : `${theme.borderClass} hover:bg-black/5`
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {splitMode === 'regex' && (
                    <div className="space-y-2.5">
                      <div className={`text-xs font-medium ${theme.mutedClass}`}>
                        常用预设规则
                      </div>
                      <div className="space-y-1.5">
                        {CHAPTER_SPLIT_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setSplitPattern(preset.pattern)}
                            className={`w-full text-left px-3 py-2 rounded-xl border text-xs transition-colors ${
                              splitPattern === preset.pattern
                                ? 'border-current bg-black/5 font-medium'
                                : `${theme.borderClass} hover:bg-black/5`
                            }`}
                          >
                            <div>{preset.label}</div>
                            <div className={`text-[11px] mt-0.5 ${theme.mutedClass}`}>
                              {preset.description}
                            </div>
                          </button>
                        ))}
                      </div>

                      <div className="space-y-1">
                        <label className={`text-xs font-medium ${theme.mutedClass}`}>
                          标题匹配正则（单行匹配）
                        </label>
                        <input
                          type="text"
                          value={splitPattern}
                          onChange={(e) => setSplitPattern(e.target.value)}
                          className={`w-full px-3 py-2 rounded-xl border bg-transparent font-mono text-xs outline-none ${theme.borderClass}`}
                        />
                      </div>
                    </div>
                  )}

                  {splitMode === 'chars' && (
                    <div className="space-y-2">
                      <div className="flex justify-between text-xs">
                        <span className={theme.mutedClass}>每章约含字数</span>
                        <span className="font-mono">{splitChunkChars} 字</span>
                      </div>
                      <input
                        type="range"
                        min={1500}
                        max={12000}
                        step={500}
                        value={splitChunkChars}
                        onChange={(e) =>
                          setSplitChunkChars(Number(e.target.value))
                        }
                        className="w-full accent-current"
                      />
                    </div>
                  )}

                  {/* Live Preview */}
                  <div className={`rounded-xl border p-3 space-y-2 ${theme.borderClass}`}>
                    {splitLoadingText ? (
                      <div className="flex items-center gap-2 text-xs py-3">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        正在读取全文用于预览…
                      </div>
                    ) : splitPreview.error ? (
                      <div className="text-xs text-red-600">
                        {splitPreview.error}
                      </div>
                    ) : (
                      <>
                        <div className="text-xs font-medium">
                          预计切分为 {splitPreview.chapters.length} 章
                        </div>
                        <ul className={`text-xs space-y-1 ${theme.mutedClass}`}>
                          {splitPreview.chapters.slice(0, 8).map((ch) => (
                            <li key={ch.order} className="truncate">
                              {ch.order}. {ch.title}（{ch.charCount} 字）
                            </li>
                          ))}
                          {splitPreview.chapters.length > 8 && (
                            <li className="opacity-70">
                              … 共 {splitPreview.chapters.length} 章
                            </li>
                          )}
                        </ul>
                      </>
                    )}
                  </div>

                  {splitError && (
                    <div className="text-xs text-red-600">{splitError}</div>
                  )}

                  <button
                    type="button"
                    disabled={
                      splitLoadingText ||
                      splitApplying ||
                      Boolean(splitPreview.error) ||
                      splitPreview.chapters.length === 0
                    }
                    onClick={handleApplyCustomSplit}
                    className={`w-full py-2.5 rounded-xl text-xs font-medium transition-opacity disabled:opacity-45 ${theme.accentBgClass}`}
                  >
                    {splitApplying ? '正在重新切分并保存…' : '应用此切分方案'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
