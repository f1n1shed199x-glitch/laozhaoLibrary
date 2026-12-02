import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookMarked,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Square,
} from 'lucide-react';
import {
  DEFAULT_BOOK_CATEGORIES,
  type LocalBookRecord,
} from '../library/types';
import {
  buildWikisourceSavePackage,
  inferCategoryFromWikisource,
} from '../library/wikisourceImporter';
import {
  isSafeWikisourceUrl,
  WikisourceClientError,
} from '../services/wikisourceClient';
import type { BookSourceConnector } from '../sources/types';
import {
  findBookBySourceBookId,
  saveBookPackage,
} from '../storage/libraryDb';
import type {
  BookStructureType,
  DetailedApiError,
  LoadedChapterContent,
  StructuredBookOutput,
  StructuredChapter,
  WikisourceBookResponse,
} from '../types/wikisource';

interface BookDetailWorkspaceProps {
  connector: BookSourceConnector;
  requestedTitle: string | null;
  bookResponse: WikisourceBookResponse | null;
  loading: boolean;
  error: DetailedApiError | null;
  onSelectBookTitle: (title: string) => void;
  onRetryBook: () => void;
  onBackMobile?: () => void;
  onSavedToShelf?: (saved: LocalBookRecord) => void;
  onOpenLocalBook?: (book: LocalBookRecord) => void;
}

type InspectorTab = 'content' | 'structured';

const STRUCTURE_LABELS: Record<BookStructureType, string> = {
  multi_page: '多页面分章书籍',
  single_page_sections: '单页多节作品',
  single_page: '单页作品',
  edition_index: '版本索引页',
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '未知';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function toDetailedError(err: unknown): DetailedApiError {
  if (err instanceof WikisourceClientError) {
    return err.info;
  }
  return {
    stage: 'unknown',
    stageLabel: '未知请求阶段',
    code: 'UNEXPECTED_CLIENT_ERROR',
    message: err instanceof Error ? err.message : '请求章节内容时发生未知错误。',
    detail: null,
    httpStatus: null,
    upstreamStatus: null,
    clientDurationMs: 0,
    timestamp: new Date().toISOString(),
  };
}

export function BookDetailWorkspace({
  connector,
  requestedTitle,
  bookResponse,
  loading,
  error,
  onSelectBookTitle,
  onRetryBook,
  onBackMobile,
  onSavedToShelf,
  onOpenLocalBook,
}: BookDetailWorkspaceProps) {
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('content');
  const [chapterFilter, setChapterFilter] = useState('');
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [loadedChapters, setLoadedChapters] = useState<
    Record<string, LoadedChapterContent>
  >({});
  const [loadingChapterIds, setLoadingChapterIds] = useState<
    Record<string, boolean>
  >({});
  const [chapterErrors, setChapterErrors] = useState<
    Record<string, DetailedApiError>
  >({});

  // Batch fetching state for multi-page books
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    currentTitle: string;
  } | null>(null);
  const batchStopRef = useRef(false);
  const activeAbortRef = useRef<AbortController | null>(null);

  // Structured JSON export/copy feedback
  const [includeBlocksInJson, setIncludeBlocksInJson] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  // Phase 3: Save to IndexedDB local bookshelf state
  const [existingLocalBook, setExistingLocalBook] =
    useState<LocalBookRecord | null>(null);
  const [importCategory, setImportCategory] = useState<string>('古典文学');
  const [savingToShelf, setSavingToShelf] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const book = bookResponse?.book ?? null;

  useEffect(() => {
    setSaveNotice(null);
    setSaveError(null);
    if (!book) {
      setExistingLocalBook(null);
      return;
    }
    setImportCategory(inferCategoryFromWikisource(book));
    let cancelled = false;
    void findBookBySourceBookId(book.id)
      .then((found) => {
        if (!cancelled) {
          setExistingLocalBook(found);
          if (found?.category) {
            setImportCategory(found.category);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setExistingLocalBook(null);
      });
    return () => {
      cancelled = true;
    };
  }, [book?.id]);

  const handleSaveToLocalShelf = useCallback(async () => {
    if (!book || book.chapters.length === 0) return;
    setSavingToShelf(true);
    setSaveError(null);
    setSaveNotice(null);
    try {
      const pkg = buildWikisourceSavePackage({
        book,
        loadedChapters,
        category: importCategory,
        existingBookId: existingLocalBook?.id ?? null,
        existingImportedAt: existingLocalBook?.importedAt ?? null,
      });
      const saved = await saveBookPackage(pkg);
      setExistingLocalBook(saved);
      onSavedToShelf?.(saved);
      setSaveNotice(
        `已持久化保存到本地书架（含 ${saved.loadedChapterCount}/${saved.chapterCount} 章正文，约 ${saved.totalChars.toLocaleString('zh-CN')} 字）。`,
      );
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? `保存到本地 IndexedDB 失败：${err.message}`
          : '保存到本地书架失败。',
      );
    } finally {
      setSavingToShelf(false);
    }
  }, [
    book,
    existingLocalBook,
    importCategory,
    loadedChapters,
    onSavedToShelf,
  ]);

  const fetchSingleChapter = useCallback(
    async (
      chapter: StructuredChapter,
      options: { force?: boolean; signal?: AbortSignal } = {},
    ): Promise<LoadedChapterContent | null> => {
      if (!options.force && loadedChapters[chapter.id]) {
        return loadedChapters[chapter.id];
      }

      setLoadingChapterIds((prev) => ({ ...prev, [chapter.id]: true }));
      setChapterErrors((prev) => {
        if (!prev[chapter.id]) return prev;
        const next = { ...prev };
        delete next[chapter.id];
        return next;
      });

      try {
        const content = await connector.getChapterContent(chapter, options.signal);
        if (options.signal?.aborted) return null;
        setLoadedChapters((prev) => ({ ...prev, [chapter.id]: content }));
        return content;
      } catch (err) {
        if (options.signal?.aborted) return null;
        const detailed = toDetailedError(err);
        setChapterErrors((prev) => ({ ...prev, [chapter.id]: detailed }));
        return null;
      } finally {
        setLoadingChapterIds((prev) => {
          const next = { ...prev };
          delete next[chapter.id];
          return next;
        });
      }
    },
    [connector, loadedChapters],
  );

  // Reset chapter states whenever a different book finishes loading
  useEffect(() => {
    batchStopRef.current = true;
    activeAbortRef.current?.abort();
    setBatchRunning(false);
    setBatchProgress(null);
    setChapterFilter('');
    setChapterErrors({});
    setLoadingChapterIds({});
    setCopiedJson(false);

    if (!book) {
      setLoadedChapters({});
      setActiveChapterId(null);
      return;
    }

    // Seed inline chapters immediately (single_page / single_page_sections)
    const initialLoaded: Record<string, LoadedChapterContent> = {};
    for (const ch of book.chapters) {
      if (ch.mode === 'inline' && Array.isArray(ch.blocks)) {
        const plainText =
          ch.plainText ?? ch.blocks.map((b) => b.text).join('\n\n');
        initialLoaded[ch.id] = {
          chapterId: ch.id,
          pageTitle: ch.pageTitle,
          title: ch.title,
          sourceUrl: ch.sourceUrl,
          revId: book.revision.revId,
          charCount: ch.charCount ?? plainText.replace(/\s/g, '').length,
          blockCount: ch.blocks.length,
          truncated: false,
          blocks: ch.blocks,
          plainText,
          fetchedAt: bookResponse?.meta.timestamp || new Date().toISOString(),
          clientDurationMs: 0,
          upstreamDurationMs: 0,
        };
      }
    }

    setLoadedChapters(initialLoaded);
    const firstChapter = book.chapters[0] ?? null;
    setActiveChapterId(firstChapter ? firstChapter.id : null);

    // For multi-page books, automatically fetch chapter 1 so content is verified immediately
    if (firstChapter && firstChapter.mode === 'subpage') {
      const controller = new AbortController();
      activeAbortRef.current = controller;
      setLoadingChapterIds({ [firstChapter.id]: true });

      void connector
        .getChapterContent(firstChapter, controller.signal)
        .then((content) => {
          if (controller.signal.aborted) return;
          setLoadedChapters((prev) => ({ ...prev, [firstChapter.id]: content }));
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setChapterErrors((prev) => ({
            ...prev,
            [firstChapter.id]: toDetailedError(err),
          }));
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoadingChapterIds((prev) => {
              const next = { ...prev };
              delete next[firstChapter.id];
              return next;
            });
          }
        });
    }

    return () => {
      batchStopRef.current = true;
      activeAbortRef.current?.abort();
    };
  }, [book?.id, book?.requestedTitle, bookResponse?.meta.timestamp, connector]);

  const handleSelectChapter = useCallback(
    (chapter: StructuredChapter) => {
      setActiveChapterId(chapter.id);
      if (!loadedChapters[chapter.id] && !loadingChapterIds[chapter.id]) {
        void fetchSingleChapter(chapter);
      }
    },
    [fetchSingleChapter, loadedChapters, loadingChapterIds],
  );

  const handleBatchFetch = useCallback(
    async (count: number) => {
      if (!book || batchRunning) return;
      const pending = book.chapters.filter(
        (ch) => !ch.isCompilation && !loadedChapters[ch.id],
      );
      const targets = pending.slice(0, count);
      if (targets.length === 0) return;

      batchStopRef.current = false;
      setBatchRunning(true);
      setBatchProgress({
        done: 0,
        total: targets.length,
        currentTitle: targets[0].title,
      });

      const controller = new AbortController();
      activeAbortRef.current = controller;

      for (let i = 0; i < targets.length; i += 1) {
        if (batchStopRef.current || controller.signal.aborted) break;
        const target = targets[i];
        setBatchProgress({
          done: i,
          total: targets.length,
          currentTitle: target.title,
        });
        await fetchSingleChapter(target, { signal: controller.signal });
        setBatchProgress({
          done: i + 1,
          total: targets.length,
          currentTitle: target.title,
        });

        // Respect Wikisource rate limits with gentle pacing between pages
        if (i + 1 < targets.length && !batchStopRef.current) {
          await new Promise((resolve) => setTimeout(resolve, 260));
        }
      }

      setBatchRunning(false);
    },
    [batchRunning, book, fetchSingleChapter, loadedChapters],
  );

  const handleStopBatch = useCallback(() => {
    batchStopRef.current = true;
    activeAbortRef.current?.abort();
    setBatchRunning(false);
  }, []);

  const filteredChapters = useMemo(() => {
    if (!book) return [];
    const q = chapterFilter.trim().toLowerCase();
    if (!q) return book.chapters;
    return book.chapters.filter(
      (ch) =>
        ch.title.toLowerCase().includes(q) ||
        ch.pageTitle.toLowerCase().includes(q) ||
        String(ch.order).includes(q),
    );
  }, [book, chapterFilter]);

  const activeChapter = useMemo(() => {
    if (!book || !activeChapterId) return null;
    return book.chapters.find((c) => c.id === activeChapterId) ?? null;
  }, [activeChapterId, book]);

  const activeChapterIndex = useMemo(() => {
    if (!book || !activeChapter) return -1;
    return book.chapters.findIndex((c) => c.id === activeChapter.id);
  }, [activeChapter, book]);

  const loadedStats = useMemo(() => {
    if (!book) {
      return { loadedCount: 0, pendingCount: 0, totalChars: 0 };
    }
    let loadedCount = 0;
    let totalChars = 0;
    for (const ch of book.chapters) {
      const data = loadedChapters[ch.id];
      if (data) {
        loadedCount += 1;
        totalChars += data.charCount;
      }
    }
    const pendingCount = book.chapters.filter(
      (ch) => !ch.isCompilation && !loadedChapters[ch.id],
    ).length;
    return { loadedCount, pendingCount, totalChars };
  }, [book, loadedChapters]);

  const structuredOutput: StructuredBookOutput | null = useMemo(() => {
    if (!book) return null;
    return {
      id: book.id,
      source: {
        id: book.sourceId,
        name: book.sourceName,
        url: book.sourceUrl,
        license: book.license,
        revision: book.revision,
      },
      title: book.title,
      authors: book.authors,
      authorText: book.authorText,
      dynasty: book.dynasty,
      summary: book.summary,
      structureType: book.structureType,
      totalChapters: book.chapters.length,
      loadedChapters: loadedStats.loadedCount,
      totalLoadedChars: loadedStats.totalChars,
      chapters: book.chapters.map((ch) => {
        const fetched = loadedChapters[ch.id];
        return {
          order: ch.order,
          title: ch.title,
          pageTitle: ch.pageTitle,
          sourceUrl: ch.sourceUrl,
          status: fetched ? 'loaded' : 'pending',
          charCount: fetched ? fetched.charCount : 0,
          content: fetched ? fetched.plainText : null,
          blocks: includeBlocksInJson && fetched ? fetched.blocks : null,
        };
      }),
    };
  }, [book, includeBlocksInJson, loadedChapters, loadedStats]);

  const structuredJsonPreview = useMemo(() => {
    if (!structuredOutput) return '';
    // Keep preview snappy if a massive book has many loaded chapters
    const serialized = JSON.stringify(structuredOutput, null, 2);
    if (serialized.length > 60_000) {
      return `${serialized.slice(0, 60_000)}\n\n...（预览已截断，完整内容请使用「复制 JSON」或「导出 JSON」）`;
    }
    return serialized;
  }, [structuredOutput]);

  const handleCopyJson = useCallback(async () => {
    if (!structuredOutput) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(structuredOutput, null, 2));
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 2000);
    } catch {
      // Fallback: silent no-op if clipboard blocked
    }
  }, [structuredOutput]);

  const handleDownloadJson = useCallback(() => {
    if (!structuredOutput) return;
    const blob = new Blob([JSON.stringify(structuredOutput, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${structuredOutput.title.replace(/[\\/:*?"<>|]/g, '_')}_structured.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [structuredOutput]);

  // Empty state before selecting any book
  if (!requestedTitle && !loading && !book && !error) {
    return (
      <section
        aria-label="书籍解析与结构化输出"
        className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-16 flex flex-col items-center justify-center text-center gap-3 min-h-[420px]"
      >
        <BookOpen className="w-8 h-8 text-[#A8A29E]" aria-hidden="true" />
        <div className="space-y-1.5 max-w-md">
          <h2 className="font-serif text-lg font-semibold text-[#1C1917]">
            从左侧搜索结果选择一部作品开始解析
          </h2>
          <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
            系统将调用 <code className="font-mono text-[#1C1917]">/api/wikisource/book</code>{' '}
            自动提取书名、作者、修订信息，识别单页、多页分章或版本索引结构，并按原书顺序整理章节列表与正文。
          </p>
        </div>
      </section>
    );
  }

  // Loading state
  if (loading) {
    return (
      <section
        aria-label="正在解析书籍结构"
        className="bg-white border border-[#E6E1D8] rounded-lg p-6 space-y-5 min-h-[420px]"
      >
        {onBackMobile && (
          <button
            type="button"
            onClick={onBackMobile}
            className="lg:hidden inline-flex items-center gap-1.5 text-sm font-medium text-[#1E3A5F] min-h-[44px]"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>返回检索列表</span>
          </button>
        )}
        <div className="flex items-center gap-2.5 text-sm text-[#57534E]">
          <Loader2 className="w-4 h-4 animate-spin text-[#1E3A5F]" aria-hidden="true" />
          <span>正在解析「{requestedTitle}」的元数据与章节结构…</span>
        </div>
        <div className="space-y-3 pt-2">
          <div className="h-7 w-2/5 bg-[#EFECE6] rounded" />
          <div className="h-4 w-3/4 bg-[#F5F2EC] rounded" />
          <div className="h-4 w-1/2 bg-[#F5F2EC] rounded" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-4">
            <div className="h-10 bg-[#F5F2EC] rounded" />
            <div className="h-10 bg-[#F5F2EC] rounded" />
            <div className="h-10 bg-[#F5F2EC] rounded" />
            <div className="h-10 bg-[#F5F2EC] rounded" />
          </div>
        </div>
      </section>
    );
  }

  // Error state
  if (error) {
    return (
      <section
        aria-label="书籍解析失败"
        className="bg-white border border-[#E5C5C5] rounded-lg p-6 space-y-4"
      >
        {onBackMobile && (
          <button
            type="button"
            onClick={onBackMobile}
            className="lg:hidden inline-flex items-center gap-1.5 text-sm font-medium text-[#1E3A5F] min-h-[44px]"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>返回检索列表</span>
          </button>
        )}
        <div className="flex items-start gap-2.5">
          <AlertCircle className="w-5 h-5 text-[#991B1B] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1.5 min-w-0">
            <h2 className="text-sm font-semibold text-[#991B1B]">
              书籍解析失败 · {error.stageLabel}
            </h2>
            <p className="text-sm text-[#1C1917]">{error.message}</p>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums text-[#78716C]">
              <span>目标：{requestedTitle}</span>
              <span aria-hidden="true">·</span>
              <span>代码：{error.code}</span>
              {error.httpStatus !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>HTTP {error.httpStatus}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>耗时 {error.clientDurationMs} ms</span>
            </div>
            {error.detail && (
              <p className="text-xs font-mono text-[#78716C] break-all">
                详情：{error.detail}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onRetryBook}
          className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium rounded-md border border-[#DDD6CA] bg-white text-[#1C1917] hover:border-[#1E3A5F] hover:text-[#1E3A5F] transition-colors whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>重新解析</span>
        </button>
      </section>
    );
  }

  if (!book || !bookResponse) return null;

  const safeBookUrl = isSafeWikisourceUrl(book.sourceUrl)
    ? book.sourceUrl
    : undefined;
  const activeContent = activeChapter ? loadedChapters[activeChapter.id] : null;
  const activeLoading = activeChapter
    ? Boolean(loadingChapterIds[activeChapter.id])
    : false;
  const activeError = activeChapter ? chapterErrors[activeChapter.id] ?? null : null;
  const nextBatchSize = Math.min(5, loadedStats.pendingCount);

  return (
    <div className="space-y-5">
      {/* Structured Book Metadata Header */}
      <section
        aria-label={`书籍元数据：${book.displayTitle}`}
        className="bg-white border border-[#E6E1D8] rounded-lg overflow-hidden"
      >
        <div className="px-5 sm:px-6 py-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              {onBackMobile && (
                <button
                  type="button"
                  onClick={onBackMobile}
                  className="lg:hidden inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F] min-h-[40px] whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  <span>返回检索</span>
                </button>
              )}
              {book.parentBookTitle && (
                <button
                  type="button"
                  onClick={() => onSelectBookTitle(book.parentBookTitle!)}
                  className="inline-flex items-center gap-1.5 px-3 min-h-[34px] text-xs font-medium text-[#1E3A5F] bg-[#F3F6FA] hover:bg-[#E7EEF7] rounded-md transition-colors whitespace-nowrap"
                >
                  <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>切换到整书「{book.parentBookTitle}」整理全部章节</span>
                </button>
              )}
            </div>

            {safeBookUrl && (
              <a
                href={safeBookUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0"
              >
                <span>维基文库原页</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
          </div>

          <div className="space-y-1.5">
            <h2 className="font-serif text-2xl font-semibold text-[#1C1917] leading-snug text-balance">
              {book.displayTitle}
            </h2>

            <dl className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm text-[#44403C] tabular-nums">
              <div className="inline-flex items-center gap-1">
                <dt className="text-[#78716C]">作者：</dt>
                <dd className="font-medium text-[#1C1917]">{book.authorText}</dd>
              </div>
              {book.dynasty && (
                <>
                  <span aria-hidden="true" className="text-[#D6D0C4]">·</span>
                  <div className="inline-flex items-center gap-1">
                    <dt className="text-[#78716C]">时期：</dt>
                    <dd>{book.dynasty}</dd>
                  </div>
                </>
              )}
              <span aria-hidden="true" className="text-[#D6D0C4]">·</span>
              <div className="inline-flex items-center gap-1">
                <dt className="text-[#78716C]">结构：</dt>
                <dd className="font-medium text-[#1E3A5F]">
                  {STRUCTURE_LABELS[book.structureType]}
                  {book.chapters.length > 0 && `（共 ${book.chapters.length} 章）`}
                  {book.structureType === 'edition_index' &&
                    `（发现 ${book.editions.length} 个版本入口）`}
                </dd>
              </div>
            </dl>
          </div>

          {book.summary && (
            <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
              {book.summary}
            </p>
          )}
        </div>

        {/* Revision & Source Provenance Strip */}
        <div className="px-5 sm:px-6 py-3 bg-[#FCFBF8] border-t border-[#EFECE6] flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs text-[#78716C] tabular-nums">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span>来源：{book.sourceName}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">修订 #{book.revision.revId}</span>
            {book.revision.timestamp && (
              <>
                <span aria-hidden="true">·</span>
                <span>更新 {formatDateTime(book.revision.timestamp)}</span>
              </>
            )}
            {book.revision.user && (
              <>
                <span aria-hidden="true">·</span>
                <span>修订者 {book.revision.user}</span>
              </>
            )}
          </div>
          <span className="font-mono">
            解析耗时 {bookResponse.clientDurationMs} ms
          </span>
        </div>

        {/* Phase 3: Save Wikisource Book into Local IndexedDB Bookshelf */}
        {book.chapters.length > 0 && (
          <div className="px-5 sm:px-6 py-3.5 border-t border-[#EFECE6] bg-white space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#44403C]">
                <label htmlFor="ws-import-category" className="text-[#78716C]">
                  导入分类：
                </label>
                <select
                  id="ws-import-category"
                  value={importCategory}
                  onChange={(e) => setImportCategory(e.target.value)}
                  className="px-2.5 min-h-[34px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                >
                  {DEFAULT_BOOK_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <span className="text-[#78716C] tabular-nums">
                  当前将保存全部 {book.chapters.length} 章目录及已抓取的{' '}
                  {loadedStats.loadedCount} 章正文（未抓取章节可在书架中随时补全）
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {existingLocalBook && onOpenLocalBook && (
                  <button
                    type="button"
                    onClick={() => onOpenLocalBook(existingLocalBook)}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[38px] text-xs font-medium text-[#1E3A5F] bg-[#F3F6FA] hover:bg-[#E7EEF7] rounded-md transition-colors whitespace-nowrap"
                  >
                    <BookMarked className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>在书架中查看</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingToShelf || batchRunning}
                  onClick={() => void handleSaveToLocalShelf()}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                >
                  {savingToShelf ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <BookMarked className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {savingToShelf
                      ? '正在保存…'
                      : existingLocalBook
                        ? '同步更新到本地书架'
                        : '导入到本地书架'}
                  </span>
                </button>
              </div>
            </div>

            {saveNotice && (
              <p className="text-xs text-[#15803D]">{saveNotice}</p>
            )}
            {saveError && (
              <p className="text-xs text-[#991B1B]" role="alert">
                {saveError}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Edition Index Picker (e.g. 史記 版本页) */}
      {book.structureType === 'edition_index' && (
        <section
          aria-label="版本选择"
          className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-4"
        >
          <div className="space-y-1">
            <h3 className="font-serif text-base font-semibold text-[#1C1917]">
              检测到多个版本入口，请选择具体版本解析章节
            </h3>
            <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
              《{book.title}》在中文维基文库中是版本汇总页。点击下方任意一个版本，系统将立即解析该版本的作者、章节目录与正文。
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {book.editions.map((ed) => (
              <button
                key={ed.title}
                type="button"
                onClick={() => onSelectBookTitle(ed.title)}
                className="text-left px-4 py-3 bg-[#FAF8F4] hover:bg-[#F3F6FA] border border-[#E6E1D8] hover:border-[#1E3A5F] rounded-md transition-colors flex flex-col gap-0.5 focus-visible:outline-2 focus-visible:outline-[#1E3A5F]"
              >
                <span className="font-serif text-sm font-semibold text-[#1C1917]">
                  {ed.label}
                </span>
                <span className="text-xs font-mono text-[#78716C] truncate">
                  {ed.title}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Chapters & Structured Output Workspace */}
      {book.chapters.length > 0 && (
        <>
          {/* Multi-page Progress & Batch Controls */}
          <section
            aria-label="章节获取进度与批量控制"
            className="bg-white border border-[#E6E1D8] rounded-lg px-5 py-3.5 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm text-[#44403C] tabular-nums">
              <span>
                已获取正文：
                <strong className="font-mono font-semibold text-[#1C1917]">
                  {loadedStats.loadedCount} / {book.chapters.length}
                </strong>{' '}
                章
              </span>
              <span aria-hidden="true" className="text-[#D6D0C4]">·</span>
              <span>
                已解析字数：
                <strong className="font-mono font-semibold text-[#1C1917]">
                  {loadedStats.totalChars.toLocaleString('zh-CN')}
                </strong>{' '}
                字
              </span>
              {batchRunning && batchProgress && (
                <>
                  <span aria-hidden="true" className="text-[#D6D0C4]">·</span>
                  <span className="inline-flex items-center gap-1.5 text-[#1E3A5F]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    <span>
                      批量获取中 {batchProgress.done}/{batchProgress.total}（
                      {batchProgress.currentTitle}）
                    </span>
                  </span>
                </>
              )}
            </div>

            {book.structureType === 'multi_page' && (
              <div className="flex items-center gap-2">
                {batchRunning ? (
                  <button
                    type="button"
                    onClick={handleStopBatch}
                    className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-[#991B1B] bg-white border border-[#E5C5C5] hover:bg-[#FEF2F2] rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                    <span>停止获取</span>
                  </button>
                ) : (
                  loadedStats.pendingCount > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleBatchFetch(nextBatchSize)}
                        className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          批量获取下 {nextBatchSize} 章
                        </span>
                      </button>
                      {loadedStats.pendingCount > 5 && loadedStats.pendingCount <= 25 && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleBatchFetch(loadedStats.pendingCount)
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          <span>获取全部剩余（{loadedStats.pendingCount} 章）</span>
                        </button>
                      )}
                    </>
                  )
                )}
              </div>
            )}
          </section>

          {/* Split Chapter List + Content / Structured JSON Inspector */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* Ordered Chapter List */}
            <section
              aria-label="章节列表"
              className="xl:col-span-4 bg-white border border-[#E6E1D8] rounded-lg overflow-hidden"
            >
              <div className="px-4 py-3 border-b border-[#EFECE6] bg-[#FCFBF8] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#1C1917]">
                    章节目录（按原书顺序）
                  </h3>
                  <span className="text-xs font-mono tabular-nums text-[#78716C]">
                    {filteredChapters.length} / {book.chapters.length}
                  </span>
                </div>

                {book.chapters.length > 12 && (
                  <div className="relative">
                    <Search
                      className="w-3.5 h-3.5 text-[#78716C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={chapterFilter}
                      onChange={(e) => setChapterFilter(e.target.value)}
                      placeholder="筛选章节标题或序号…"
                      className="w-full pl-8 pr-3 min-h-[36px] text-xs bg-white border border-[#DDD6CA] rounded text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F]"
                    />
                  </div>
                )}
              </div>

              <ul className="divide-y divide-[#EFECE6] max-h-[560px] overflow-y-auto">
                {filteredChapters.map((ch) => {
                  const isSelected = activeChapterId === ch.id;
                  const fetched = loadedChapters[ch.id];
                  const isChLoading = Boolean(loadingChapterIds[ch.id]);
                  const chErr = chapterErrors[ch.id];

                  return (
                    <li key={ch.id}>
                      <button
                        type="button"
                        onClick={() => handleSelectChapter(ch)}
                        className={`w-full text-left px-4 py-3 transition-colors flex flex-col gap-1 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#1E3A5F] ${
                          isSelected
                            ? 'bg-[#F3F6FA]'
                            : 'hover:bg-[#FAF8F4]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className={`text-sm leading-snug break-words ${
                              isSelected
                                ? 'font-semibold text-[#1E3A5F]'
                                : 'font-medium text-[#1C1917]'
                            }`}
                          >
                            <span className="font-mono text-xs text-[#78716C] mr-1.5 tabular-nums">
                              {String(ch.order).padStart(2, '0')}.
                            </span>
                            {ch.title}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                          <span className="font-mono text-[#78716C] truncate">
                            {ch.pageTitle}
                          </span>
                          <span className="shrink-0 whitespace-nowrap">
                            {isChLoading ? (
                              <span className="text-[#1E3A5F]">获取中…</span>
                            ) : chErr ? (
                              <span className="text-[#B91C1C]">获取失败</span>
                            ) : fetched ? (
                              <span className="text-[#15803D]">
                                已获取 · {fetched.charCount.toLocaleString('zh-CN')} 字
                              </span>
                            ) : (
                              <span className="text-[#A8A29E]">点击获取</span>
                            )}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
                {filteredChapters.length === 0 && (
                  <li className="px-4 py-8 text-center text-xs text-[#78716C]">
                    未找到匹配的章节
                  </li>
                )}
              </ul>
            </section>

            {/* Right Panel: Chapter Content Preview / Structured JSON Output */}
            <section
              aria-label="正文与结构化输出检视"
              className="xl:col-span-8 bg-white border border-[#E6E1D8] rounded-lg overflow-hidden"
            >
              {/* Segmented Tab Switcher */}
              <div className="px-4 sm:px-5 py-3 border-b border-[#EFECE6] bg-[#FCFBF8] flex flex-wrap items-center justify-between gap-3">
                <div
                  role="tablist"
                  aria-label="输出视图切换"
                  className="inline-flex items-center p-0.5 bg-[#EFECE6] rounded-md"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={inspectorTab === 'content'}
                    onClick={() => setInspectorTab('content')}
                    className={`inline-flex items-center gap-1.5 px-3 min-h-[34px] text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      inspectorTab === 'content'
                        ? 'bg-white text-[#1C1917] shadow-2xs'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>章节正文解析</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={inspectorTab === 'structured'}
                    onClick={() => setInspectorTab('structured')}
                    className={`inline-flex items-center gap-1.5 px-3 min-h-[34px] text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      inspectorTab === 'structured'
                        ? 'bg-white text-[#1C1917] shadow-2xs'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>结构化输出 (JSON)</span>
                  </button>
                </div>

                {inspectorTab === 'content' && activeChapter && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={activeChapterIndex <= 0}
                      onClick={() => {
                        if (activeChapterIndex > 0) {
                          handleSelectChapter(book.chapters[activeChapterIndex - 1]);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 min-h-[34px] text-xs font-medium rounded border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>上一章</span>
                    </button>
                    <button
                      type="button"
                      disabled={
                        activeChapterIndex < 0 ||
                        activeChapterIndex >= book.chapters.length - 1
                      }
                      onClick={() => {
                        if (
                          activeChapterIndex >= 0 &&
                          activeChapterIndex < book.chapters.length - 1
                        ) {
                          handleSelectChapter(book.chapters[activeChapterIndex + 1]);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 min-h-[34px] text-xs font-medium rounded border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
                    >
                      <span>下一章</span>
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}

                {inspectorTab === 'structured' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs text-[#57534E] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeBlocksInJson}
                        onChange={(e) => setIncludeBlocksInJson(e.target.checked)}
                        className="accent-[#1E3A5F]"
                      />
                      <span>包含段落块明细</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleCopyJson()}
                      className="inline-flex items-center gap-1.5 px-3 min-h-[34px] text-xs font-medium rounded border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] transition-colors whitespace-nowrap"
                    >
                      {copiedJson ? (
                        <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>{copiedJson ? '已复制' : '复制 JSON'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadJson}
                      className="inline-flex items-center gap-1.5 px-3 min-h-[34px] text-xs font-medium rounded bg-[#1E3A5F] text-white hover:bg-[#162C49] transition-colors whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>导出 JSON</span>
                    </button>
                  </div>
                )}
              </div>

              {inspectorTab === 'content' ? (
                <div className="p-5 sm:p-7">
                  {!activeChapter ? (
                    <p className="text-sm text-[#78716C] py-10 text-center">
                      请从左侧章节列表中选择任意一章查看解析正文。
                    </p>
                  ) : activeLoading ? (
                    <div className="py-10 space-y-4">
                      <div className="flex items-center gap-2 text-sm text-[#57534E]">
                        <Loader2
                          className="w-4 h-4 animate-spin text-[#1E3A5F]"
                          aria-hidden="true"
                        />
                        <span>正在获取「{activeChapter.title}」正文…</span>
                      </div>
                      <div className="space-y-2.5">
                        <div className="h-4 w-full bg-[#F5F2EC] rounded" />
                        <div className="h-4 w-11/12 bg-[#F5F2EC] rounded" />
                        <div className="h-4 w-4/5 bg-[#F5F2EC] rounded" />
                      </div>
                    </div>
                  ) : activeError ? (
                    <div className="p-4 border border-[#E5C5C5] rounded-md space-y-2.5">
                      <div className="flex items-center gap-2 text-sm font-semibold text-[#991B1B]">
                        <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>章节正文获取失败 · {activeError.stageLabel}</span>
                      </div>
                      <p className="text-sm text-[#292524]">{activeError.message}</p>
                      <button
                        type="button"
                        onClick={() =>
                          void fetchSingleChapter(activeChapter, { force: true })
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 min-h-[36px] text-xs font-medium rounded border border-[#DDD6CA] bg-white text-[#1C1917] hover:border-[#1E3A5F] hover:text-[#1E3A5F]"
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>重试本章</span>
                      </button>
                    </div>
                  ) : activeContent ? (
                    <div className="space-y-5">
                      <header className="pb-4 border-b border-[#EFECE6] space-y-1.5">
                        <div className="flex items-start justify-between gap-3">
                          <h3 className="font-serif text-lg sm:text-xl font-semibold text-[#1C1917]">
                            {activeChapter.title}
                          </h3>
                          {isSafeWikisourceUrl(activeContent.sourceUrl) && (
                            <a
                              href={activeContent.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0 mt-1"
                            >
                              <span>本章原页</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#78716C] tabular-nums">
                          <span>第 {activeChapter.order} 章</span>
                          <span aria-hidden="true">·</span>
                          <span>约 {activeContent.charCount.toLocaleString('zh-CN')} 字</span>
                          <span aria-hidden="true">·</span>
                          <span>{activeContent.blockCount} 段</span>
                          {activeContent.revId > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">修订 #{activeContent.revId}</span>
                            </>
                          )}
                          {activeContent.clientDurationMs > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">
                                耗时 {activeContent.clientDurationMs} ms
                              </span>
                            </>
                          )}
                        </div>
                      </header>

                      {activeContent.blocks.length === 0 ? (
                        <p className="text-sm text-[#78716C] py-6 text-center">
                          该章节页面暂无可提取的正文文本。
                        </p>
                      ) : (
                        <div className="reading-prose max-w-prose text-[15px] sm:text-[16px] text-[#1C1917] space-y-4">
                          {activeContent.blocks.map((block, idx) => {
                            if (block.type === 'heading') {
                              return (
                                <h4
                                  key={idx}
                                  className="font-serif text-base sm:text-lg font-semibold text-[#1C1917] pt-2 pb-1 border-b border-[#EFECE6]"
                                >
                                  {block.text}
                                </h4>
                              );
                            }
                            if (block.type === 'quote') {
                              return (
                                <blockquote
                                  key={idx}
                                  className="py-3 px-4 bg-[#FAF8F4] border border-[#E6E1D8] rounded text-[#44403C] whitespace-pre-line"
                                >
                                  {block.text}
                                </blockquote>
                              );
                            }
                            if (block.type === 'verse') {
                              return (
                                <pre
                                  key={idx}
                                  className="font-serif text-[15px] leading-relaxed whitespace-pre-wrap text-[#292524] bg-[#FAF8F4] p-4 rounded border border-[#EFECE6]"
                                >
                                  {block.text}
                                </pre>
                              );
                            }
                            if (block.type === 'list-item') {
                              return (
                                <p
                                  key={idx}
                                  className="pl-4 text-[#292524] whitespace-pre-line"
                                >
                                  · {block.text}
                                </p>
                              );
                            }
                            return (
                              <p key={idx} className="whitespace-pre-line indent-8">
                                {block.text}
                              </p>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="py-10 text-center space-y-3">
                      <p className="text-sm text-[#57534E]">
                        「{activeChapter.title}」正文尚未获取
                      </p>
                      <button
                        type="button"
                        onClick={() => void fetchSingleChapter(activeChapter)}
                        className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md"
                      >
                        <span>获取本章正文</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-4 sm:p-5 space-y-3">
                  <p className="text-xs text-[#57534E] leading-relaxed">
                    下方为当前书籍的标准结构化输出（含书名、作者、来源修订、有序章节列表与已抓取正文），后续第三阶段本地书架（IndexedDB）与第四阶段阅读器将直接消费此数据结构。
                  </p>
                  <pre className="p-4 bg-[#FAF8F4] border border-[#E6E1D8] rounded-md text-xs font-mono text-[#292524] overflow-x-auto max-h-[540px] overflow-y-auto leading-relaxed">
                    {structuredJsonPreview}
                  </pre>
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
