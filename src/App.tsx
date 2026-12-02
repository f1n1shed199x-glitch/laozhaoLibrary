import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookMarked,
  BookOpen,
  FileUp,
  Link2,
  Search,
} from 'lucide-react';
import { BookDetailWorkspace } from './components/BookDetailWorkspace';
import { DiagnosticPanel } from './components/DiagnosticPanel';
import { LibraryShelfView } from './components/LibraryShelfView';
import { LocalBookDetailView } from './components/LocalBookDetailView';
import { LocalImportModal } from './components/LocalImportModal';
import { NlcSearchWorkspace } from './components/NlcSearchWorkspace';
import { OpenCatalogWorkspace } from './components/OpenCatalogWorkspace';
import { PageContentViewer } from './components/PageContentViewer';
import { CustomWebBrowserWorkspace } from './components/CustomWebBrowserWorkspace';
import { SearchResultsList } from './components/SearchResultsList';
import { UnifiedReadableSearchWorkspace } from './components/UnifiedReadableSearchWorkspace';
import type {
  LibraryStorageStats,
  LocalBookRecord,
} from './library/types';
import {
  checkFunctionsHealth,
  fetchWikisourcePage,
  searchWikisource,
  WikisourceClientError,
} from './services/wikisourceClient';
import { NLC_PROVIDER_ID } from './sources/nlcProvider';
import { OPEN_LIBRARY_PROVIDER_ID } from './sources/openLibraryProvider';
import {
  DEFAULT_BOOK_SOURCE_ID,
  getBookSource,
  getBookSources,
} from './sources/registry';
import {
  getLibraryStorageStats,
  listBooks,
} from './storage/libraryDb';
import type {
  DetailedApiError,
  DiagnosticReport,
  WikisourceBookResponse,
  WikisourcePageResponse,
  WikisourceSearchResponse,
  WikisourceSearchResult,
} from './types/wikisource';

type ActiveTab = 'shelf' | 'catalog' | 'clipper' | 'diagnostics';

const UNIFIED_SEARCH_SOURCE_ID = 'unified-readable';
const DEFAULT_TEST_KEYWORD = '红楼梦';
const QUICK_KEYWORDS = ['红楼梦', '论语', '史记', '红楼梦考证'];
const PAGE_SIZE = 10;

function createInitialReport(): DiagnosticReport {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const origin =
    typeof window !== 'undefined' ? window.location.origin : '当前站点';
  return {
    lastRunAt: null,
    totalDurationMs: null,
    keyword: DEFAULT_TEST_KEYWORD,
    runtime: null,
    pagesStage: {
      status: 'success',
      summary: isOnline ? '当前页面已正常加载' : '浏览器当前处于离线状态',
      durationMs: 0,
      httpStatus: 200,
      detail: `访问来源：${origin}`,
    },
    functionsStage: {
      status: 'idle',
      summary: '等待发起接口健康检查',
      durationMs: null,
      httpStatus: null,
      detail: null,
    },
    wikisourceStage: {
      status: 'idle',
      summary: '等待执行维基文库真实搜索测试',
      durationMs: null,
      httpStatus: null,
      detail: null,
    },
    error: null,
    searchResponse: null,
  };
}

function toDetailedError(err: unknown): DetailedApiError {
  if (err instanceof WikisourceClientError) {
    return err.info;
  }
  return {
    stage: 'unknown',
    stageLabel: '未知请求阶段',
    code: 'UNEXPECTED_CLIENT_ERROR',
    message: err instanceof Error ? err.message : '发生未知客户端错误。',
    detail: null,
    httpStatus: null,
    upstreamStatus: null,
    clientDurationMs: 0,
    timestamp: new Date().toISOString(),
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('shelf');
  const [activeSourceId, setActiveSourceId] = useState(
    UNIFIED_SEARCH_SOURCE_ID,
  );

  const availableSources = getBookSources();
  const activeConnector = getBookSource(
    activeSourceId === UNIFIED_SEARCH_SOURCE_ID
      ? DEFAULT_BOOK_SOURCE_ID
      : activeSourceId,
  );

  // Phase 3: Persistent Local IndexedDB Bookshelf state
  const [localBooks, setLocalBooks] = useState<LocalBookRecord[]>([]);
  const [storageStats, setStorageStats] = useState<LibraryStorageStats | null>(
    null,
  );
  const [shelfLoading, setShelfLoading] = useState(true);
  const [selectedLocalBook, setSelectedLocalBook] =
    useState<LocalBookRecord | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);

  // Phase 2: Book Search & Structured Book Parsing state
  const [searchInput, setSearchInput] = useState(DEFAULT_TEST_KEYWORD);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<DetailedApiError | null>(null);
  const [searchResponse, setSearchResponse] =
    useState<WikisourceSearchResponse | null>(null);

  const [selectedBookTitle, setSelectedBookTitle] = useState<string | null>(null);
  const [bookLoading, setBookLoading] = useState(false);
  const [bookError, setBookError] = useState<DetailedApiError | null>(null);
  const [bookResponse, setBookResponse] =
    useState<WikisourceBookResponse | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  // Phase 1: Diagnostics state
  const [diagKeyword, setDiagKeyword] = useState(DEFAULT_TEST_KEYWORD);
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagReport, setDiagReport] = useState<DiagnosticReport>(createInitialReport);

  const [diagSelectedTitle, setDiagSelectedTitle] = useState<string | null>(null);
  const [diagPageLoading, setDiagPageLoading] = useState(false);
  const [diagPageError, setDiagPageError] = useState<DetailedApiError | null>(null);
  const [diagPageResponse, setDiagPageResponse] =
    useState<WikisourcePageResponse | null>(null);
  const [mobileDiagReaderOpen, setMobileDiagReaderOpen] = useState(false);

  const bookAbortRef = useRef<AbortController | null>(null);
  const diagPageAbortRef = useRef<AbortController | null>(null);
  const diagAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  const refreshLocalLibrary = useCallback(async () => {
    try {
      const [books, stats] = await Promise.all([
        listBooks(),
        getLibraryStorageStats(),
      ]);
      setLocalBooks(books);
      setStorageStats(stats);
    } catch {
      // Keep UI resilient if IndexedDB is unavailable in restricted mode
    } finally {
      setShelfLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshLocalLibrary();
    return () => {
      bookAbortRef.current?.abort();
      diagPageAbortRef.current?.abort();
      diagAbortRef.current?.abort();
      searchAbortRef.current?.abort();
    };
  }, [refreshLocalLibrary]);

  const handleBookImportedOrUpdated = useCallback(
    (saved: LocalBookRecord) => {
      setLocalBooks((prev) => {
        const exists = prev.some((b) => b.id === saved.id);
        return exists
          ? prev.map((b) => (b.id === saved.id ? saved : b))
          : [saved, ...prev];
      });
      setSelectedLocalBook((prev) => (prev?.id === saved.id ? saved : prev));
      void getLibraryStorageStats().then(setStorageStats).catch(() => {});
    },
    [],
  );

  const handleBookDeleted = useCallback((bookId: string) => {
    setLocalBooks((prev) => prev.filter((b) => b.id !== bookId));
    setSelectedLocalBook((prev) => (prev?.id === bookId ? null : prev));
    void getLibraryStorageStats().then(setStorageStats).catch(() => {});
  }, []);

  // Phase 2: Search books through extensible BookSourceConnector
  const executeCatalogSearch = useCallback(
    async (query: string, offset = 0) => {
      const cleanQuery = query.trim();
      if (!cleanQuery) return;

      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setSearchLoading(true);
      setSearchError(null);

      try {
        const res = await activeConnector.search(cleanQuery, {
          limit: PAGE_SIZE,
          offset,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setSearchResponse(res);
      } catch (err) {
        if (controller.signal.aborted) return;
        setSearchResponse(null);
        setSearchError(toDetailedError(err));
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    },
    [activeConnector],
  );

  // Phase 2: Resolve book metadata, author, ordered chapters & structure
  const loadStructuredBook = useCallback(
    async (title: string) => {
      const cleanTitle = title.trim();
      if (!cleanTitle) return;

      bookAbortRef.current?.abort();
      const controller = new AbortController();
      bookAbortRef.current = controller;

      setSelectedBookTitle(cleanTitle);
      setBookLoading(true);
      setBookError(null);
      setMobileDetailOpen(true);

      try {
        const res = await activeConnector.getBookDetail(
          cleanTitle,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setBookResponse(res);
      } catch (err) {
        if (controller.signal.aborted) return;
        setBookResponse(null);
        setBookError(toDetailedError(err));
      } finally {
        if (!controller.signal.aborted) {
          setBookLoading(false);
        }
      }
    },
    [activeConnector],
  );

  // Phase 1: Raw single-page fetch for Network Diagnostics tab
  const loadDiagPageContent = useCallback(async (title: string) => {
    const cleanTitle = title.trim();
    if (!cleanTitle) return;

    diagPageAbortRef.current?.abort();
    const controller = new AbortController();
    diagPageAbortRef.current = controller;

    setDiagSelectedTitle(cleanTitle);
    setDiagPageLoading(true);
    setDiagPageError(null);
    setMobileDiagReaderOpen(true);

    try {
      const res = await fetchWikisourcePage(cleanTitle, controller.signal);
      if (controller.signal.aborted) return;
      setDiagPageResponse(res);
    } catch (err) {
      if (controller.signal.aborted) return;
      setDiagPageResponse(null);
      setDiagPageError(toDetailedError(err));
    } finally {
      if (!controller.signal.aborted) {
        setDiagPageLoading(false);
      }
    }
  }, []);

  // Phase 1: Full 3-stage connection diagnostics
  const runConnectionDiagnostics = useCallback(async () => {
    const query = diagKeyword.trim() || DEFAULT_TEST_KEYWORD;
    if (query !== diagKeyword) {
      setDiagKeyword(query);
    }

    diagAbortRef.current?.abort();
    const controller = new AbortController();
    diagAbortRef.current = controller;

    const totalStart = performance.now();
    const nowIso = new Date().toISOString();
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    const origin =
      typeof window !== 'undefined' ? window.location.origin : '当前站点';

    setDiagRunning(true);
    setDiagReport({
      lastRunAt: nowIso,
      totalDurationMs: null,
      keyword: query,
      runtime: null,
      pagesStage: {
        status: isOnline ? 'success' : 'error',
        summary: isOnline ? '当前页面已正常加载' : '浏览器报告无网络连接',
        durationMs: 0,
        httpStatus: 200,
        detail: `访问来源：${origin}`,
      },
      functionsStage: {
        status: 'running',
        summary: '正在检测同源 Pages Functions 接口…',
        durationMs: null,
        httpStatus: null,
        detail: null,
      },
      wikisourceStage: {
        status: 'idle',
        summary: '等待 Pages Functions 就绪后执行',
        durationMs: null,
        httpStatus: null,
        detail: null,
      },
      error: null,
      searchResponse: null,
    });

    let detectedRuntime: string | null = null;
    try {
      const health = await checkFunctionsHealth(controller.signal);
      if (controller.signal.aborted) return;
      detectedRuntime = health.runtime;

      setDiagReport((prev) => ({
        ...prev,
        runtime: health.runtime,
        functionsStage: {
          status: 'success',
          summary: 'Pages Functions 接口正常响应',
          durationMs: health.clientDurationMs,
          httpStatus: health.httpStatus,
          detail: `运行时：${health.runtime}`,
        },
        wikisourceStage: {
          status: 'running',
          summary: `正在通过代理搜索「${query}」…`,
          durationMs: null,
          httpStatus: null,
          detail: null,
        },
      }));
    } catch (err) {
      if (controller.signal.aborted) return;
      const detailed = toDetailedError(err);
      const totalDurationMs = Math.round(performance.now() - totalStart);

      setDiagReport((prev) => ({
        ...prev,
        totalDurationMs,
        functionsStage: {
          status: 'error',
          summary: 'Pages Functions 接口未正常响应',
          durationMs: detailed.clientDurationMs,
          httpStatus: detailed.httpStatus,
          detail: detailed.message,
        },
        wikisourceStage: {
          status: 'idle',
          summary: '因 Pages Functions 检测失败已中止',
          durationMs: null,
          httpStatus: null,
          detail: null,
        },
        error: detailed,
      }));
      setDiagRunning(false);
      return;
    }

    try {
      const searchRes = await searchWikisource(query, {
        limit: PAGE_SIZE,
        offset: 0,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const totalDurationMs = Math.round(performance.now() - totalStart);

      setDiagReport((prev) => ({
        ...prev,
        totalDurationMs,
        runtime: searchRes.meta.runtime || detectedRuntime,
        wikisourceStage: {
          status: 'success',
          summary: `成功获取 ${searchRes.results.length} 条真实结果（总命中 ${searchRes.pagination.totalHits.toLocaleString('zh-CN')}）`,
          durationMs: searchRes.clientDurationMs,
          httpStatus: searchRes.httpStatus,
          detail: `上游 API 耗时 ${searchRes.meta.upstreamDurationMs} ms · 返回 ${(searchRes.meta.responseBytes / 1024).toFixed(1)} KB`,
        },
        error: null,
        searchResponse: searchRes,
      }));

      setSearchInput(query);
      setSearchResponse(searchRes);
      setSearchError(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      const detailed = toDetailedError(err);
      const totalDurationMs = Math.round(performance.now() - totalStart);

      setDiagReport((prev) => ({
        ...prev,
        totalDurationMs,
        wikisourceStage: {
          status: 'error',
          summary: '维基文库代理请求失败',
          durationMs: detailed.clientDurationMs,
          httpStatus: detailed.httpStatus,
          detail: detailed.message,
        },
        error: detailed,
        searchResponse: null,
      }));
    } finally {
      if (!controller.signal.aborted) {
        setDiagRunning(false);
      }
    }
  }, [diagKeyword]);

  const handleCatalogResultSelect = useCallback(
    (item: WikisourceSearchResult) => {
      void loadStructuredBook(item.title);
    },
    [loadStructuredBook],
  );

  const handleDiagResultSelect = useCallback(
    (item: WikisourceSearchResult) => {
      void loadDiagPageContent(item.title);
    },
    [loadDiagPageContent],
  );

  const handleSearchFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeCatalogSearch(searchInput, 0);
  };

  const handleDiagPageChange = useCallback(
    async (nextOffset: number) => {
      const query = diagReport.searchResponse?.query || diagKeyword.trim();
      if (!query) return;
      setDiagRunning(true);
      try {
        const res = await searchWikisource(query, {
          limit: PAGE_SIZE,
          offset: nextOffset,
        });
        setDiagReport((prev) => ({
          ...prev,
          lastRunAt: new Date().toISOString(),
          searchResponse: res,
          error: null,
        }));
      } catch (err) {
        setDiagReport((prev) => ({
          ...prev,
          error: toDetailedError(err),
        }));
      } finally {
        setDiagRunning(false);
      }
    },
    [diagKeyword, diagReport.searchResponse?.query],
  );

  const pageTitle =
    activeTab === 'shelf'
      ? selectedLocalBook
        ? `书籍详情 · ${selectedLocalBook.title}`
        : '我的本地书架'
      : activeTab === 'catalog'
        ? '书源检索与书目发现'
        : activeTab === 'clipper'
          ? '自定义网页搜索'
          : '网络连接诊断';

  return (
    <div className="min-h-screen bg-[#FAF8F4] text-[#1C1917] flex flex-col lg:flex-row">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen bg-[#F5F2EB] border-r border-[#E6E1D8]">
        <div className="px-6 py-5 border-b border-[#E6E1D8]">
          <div className="flex items-center gap-2.5">
            <BookOpen className="w-5 h-5 text-[#1E3A5F] shrink-0" aria-hidden="true" />
            <span className="font-serif text-lg font-bold tracking-tight text-[#1C1917] whitespace-nowrap">
              藏书阁
            </span>
          </div>
        </div>

        <nav aria-label="主导航" className="p-3 space-y-1 flex-1">
          <button
            type="button"
            onClick={() => {
              setActiveTab('shelf');
              setSelectedLocalBook(null);
            }}
            className={`w-full flex items-center justify-between gap-2 px-3.5 min-h-[42px] text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'shelf'
                ? 'bg-white text-[#1E3A5F] border border-[#E6E1D8]'
                : 'text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE6]/70'
            }`}
          >
            <span className="inline-flex items-center gap-2.5">
              <BookMarked className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>我的书架</span>
            </span>
            <span className="text-xs font-mono tabular-nums text-[#78716C]">
              {localBooks.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('catalog')}
            className={`w-full flex items-center gap-2.5 px-3.5 min-h-[42px] text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'catalog'
                ? 'bg-white text-[#1E3A5F] border border-[#E6E1D8]'
                : 'text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE6]/70'
            }`}
          >
            <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>书源检索</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('clipper')}
            className={`w-full flex items-center gap-2.5 px-3.5 min-h-[42px] text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'clipper'
                ? 'bg-white text-[#1E3A5F] border border-[#E6E1D8]'
                : 'text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE6]/70'
            }`}
          >
            <Link2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>自定义网页</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('diagnostics')}
            className={`w-full flex items-center gap-2.5 px-3.5 min-h-[42px] text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'diagnostics'
                ? 'bg-white text-[#1E3A5F] border border-[#E6E1D8]'
                : 'text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE6]/70'
            }`}
          >
            <Activity className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>网络诊断</span>
          </button>
        </nav>

        <div className="p-5 border-t border-[#E6E1D8] space-y-1.5 text-xs text-[#78716C] leading-relaxed">
          <p className="font-medium text-[#44403C]">已接入书源</p>
          <p>
            中文维基文库（公开域正文）、中国国家图书馆（公开书目与馆藏）、Open Library（国际书目与 ISBN）及本地 EPUB / TXT。数据仅保存在本机浏览器。
          </p>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col pb-16 lg:pb-0">
        {/* Clean Top Bar */}
        <header className="sticky top-0 z-20 bg-[#FAF8F4]/95 backdrop-blur-xs border-b border-[#E6E1D8] px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookOpen
              className="w-4 h-4 text-[#1E3A5F] lg:hidden shrink-0"
              aria-hidden="true"
            />
            <h1 className="font-serif text-base sm:text-lg font-semibold text-[#1C1917] truncate">
              {pageTitle}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
          >
            <FileUp className="w-3.5 h-3.5" aria-hidden="true" />
            <span>导入 EPUB / TXT</span>
          </button>
        </header>

        <main className="flex-1 w-full max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          {activeTab === 'shelf' ? (
            selectedLocalBook ? (
              <LocalBookDetailView
                book={selectedLocalBook}
                onBack={() => setSelectedLocalBook(null)}
                onBookUpdated={handleBookImportedOrUpdated}
                onBookDeleted={handleBookDeleted}
              />
            ) : (
              <LibraryShelfView
                books={localBooks}
                stats={storageStats}
                loading={shelfLoading}
                onSelectBook={(book) => setSelectedLocalBook(book)}
                onOpenImportModal={() => setImportModalOpen(true)}
                onGoToCatalog={() => setActiveTab('catalog')}
              />
            )
          ) : activeTab === 'catalog' ? (
            <div className="space-y-6">
              {/* Top Independent Provider Switcher (One-Click Unified Search + Individual Platforms) */}
              <div
                role="tablist"
                aria-label="选择图书资源平台"
                className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#E6E1D8] rounded-lg px-5 py-3.5"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#57534E]">
                  <span className="font-medium text-[#1C1917]">检索方式：</span>
                  <div className="inline-flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeSourceId === UNIFIED_SEARCH_SOURCE_ID}
                      onClick={() => setActiveSourceId(UNIFIED_SEARCH_SOURCE_ID)}
                      className={`px-3 min-h-[36px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        activeSourceId === UNIFIED_SEARCH_SOURCE_ID
                          ? 'bg-[#1E3A5F] text-white'
                          : 'bg-[#F5F2EB] text-[#44403C] hover:bg-[#EAE5DA] hover:text-[#1C1917]'
                      }`}
                    >
                      一键搜全本（推荐）
                    </button>
                    {availableSources.map((src) => (
                      <button
                        key={src.id}
                        type="button"
                        role="tab"
                        aria-selected={activeSourceId === src.id}
                        onClick={() => setActiveSourceId(src.id)}
                        className={`px-3 min-h-[36px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          activeSourceId === src.id
                            ? 'bg-[#1E3A5F] text-white'
                            : 'bg-[#F5F2EB] text-[#44403C] hover:bg-[#EAE5DA] hover:text-[#1C1917]'
                        }`}
                      >
                        {src.name}
                      </button>
                    ))}
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeSourceId === NLC_PROVIDER_ID}
                      onClick={() => setActiveSourceId(NLC_PROVIDER_ID)}
                      className={`px-3 min-h-[36px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        activeSourceId === NLC_PROVIDER_ID
                          ? 'bg-[#1E3A5F] text-white'
                          : 'bg-[#F5F2EB] text-[#44403C] hover:bg-[#EAE5DA] hover:text-[#1C1917]'
                      }`}
                    >
                      中国国家图书馆
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeSourceId === OPEN_LIBRARY_PROVIDER_ID}
                      onClick={() => setActiveSourceId(OPEN_LIBRARY_PROVIDER_ID)}
                      className={`px-3 min-h-[36px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        activeSourceId === OPEN_LIBRARY_PROVIDER_ID
                          ? 'bg-[#1E3A5F] text-white'
                          : 'bg-[#F5F2EB] text-[#44403C] hover:bg-[#EAE5DA] hover:text-[#1C1917]'
                      }`}
                    >
                      国际开放书目（Open Library）
                    </button>
                  </div>
                </div>
                <span className="text-xs text-[#78716C]">
                  {activeSourceId === UNIFIED_SEARCH_SOURCE_ID
                    ? '不区分平台 · 同时检索全部合法可读正文书源'
                    : activeSourceId === NLC_PROVIDER_ID
                      ? '独立国图书目 Provider · 公开馆藏与官方 SSO 指引'
                      : activeSourceId === OPEN_LIBRARY_PROVIDER_ID
                        ? '阶段 E 合规国际书目与 ISBN · 含 Z-Library 边界评估'
                        : `${activeConnector.domain} · 公开域文本与章节解析`}
                </span>
              </div>

              {activeSourceId === UNIFIED_SEARCH_SOURCE_ID ? (
                <UnifiedReadableSearchWorkspace
                  localBooks={localBooks}
                  onSavedToShelf={handleBookImportedOrUpdated}
                  onOpenLocalBook={(savedBook) => {
                    setSelectedLocalBook(savedBook);
                    setActiveTab('shelf');
                  }}
                />
              ) : activeSourceId === NLC_PROVIDER_ID ? (
                <NlcSearchWorkspace
                  onSavedToShelf={handleBookImportedOrUpdated}
                  onOpenLocalBook={(savedBook) => {
                    setSelectedLocalBook(savedBook);
                    setActiveTab('shelf');
                  }}
                />
              ) : activeSourceId === OPEN_LIBRARY_PROVIDER_ID ? (
                <OpenCatalogWorkspace
                  onSavedToShelf={handleBookImportedOrUpdated}
                  onOpenLocalBook={(savedBook) => {
                    setSelectedLocalBook(savedBook);
                    setActiveTab('shelf');
                  }}
                />
              ) : (
                <>
              {/* Search & Source Selector Card */}
              <section
                aria-label="书源检索栏"
                className="bg-white border border-[#E6E1D8] rounded-lg p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-[#1C1917]">
                    {activeConnector.name} · 书目与多页章节解析
                  </span>
                  <span className="text-xs font-mono text-[#78716C]">
                    {activeConnector.domain} · 公开域文本代理
                  </span>
                </div>

                <form
                  onSubmit={handleSearchFormSubmit}
                  className="flex flex-col sm:flex-row gap-2.5"
                >
                  <label htmlFor="catalog-search-input" className="sr-only">
                    输入书名、篇名或作者进行检索
                  </label>
                  <div className="relative flex-1">
                    <Search
                      className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      id="catalog-search-input"
                      type="search"
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="输入书名、篇名或作者（如：红楼梦、论语、史记）"
                      maxLength={120}
                      className="w-full pl-10 pr-4 min-h-[44px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white transition-colors"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={searchLoading}
                    className="px-6 min-h-[44px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
                  >
                    {searchLoading ? '检索中…' : '检索书籍'}
                  </button>
                </form>

                <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C]">
                  <span>多结构测试示例：</span>
                  {QUICK_KEYWORDS.map((word) => (
                    <button
                      key={word}
                      type="button"
                      onClick={() => {
                        setSearchInput(word);
                        void executeCatalogSearch(word, 0);
                      }}
                      className="px-2.5 py-1 text-xs font-medium text-[#44403C] bg-[#F5F2EB] hover:bg-[#EAE5DA] hover:text-[#1C1917] rounded transition-colors whitespace-nowrap"
                    >
                      {word}
                    </button>
                  ))}
                </div>
              </section>

              {/* Two-column Search Results + Structured Book Parser Split */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#1C1917]">
                      书目检索结果
                    </h2>
                    <span className="text-xs text-[#78716C]">
                      选择条目解析并导入书架
                    </span>
                  </div>
                  <SearchResultsList
                    response={searchResponse}
                    loading={searchLoading}
                    error={searchError}
                    selectedTitle={selectedBookTitle}
                    onSelectResult={handleCatalogResultSelect}
                    onSelectParentBook={(parent) => void loadStructuredBook(parent)}
                    onPageChange={(nextOffset) =>
                      void executeCatalogSearch(
                        searchResponse?.query || searchInput,
                        nextOffset,
                      )
                    }
                    actionLabel="解析书籍"
                    activeActionLabel="当前解析"
                    emptyPrompt="输入关键词（例如点击上方「红楼梦」「论语」「史记」）检索中文维基文库，解析后可直接导入到本地书架。"
                  />
                </div>

                <div
                  className={`lg:col-span-8 ${
                    mobileDetailOpen
                      ? 'fixed inset-0 z-30 bg-[#FAF8F4] overflow-y-auto p-4 pb-20 lg:static lg:inset-auto lg:z-auto lg:bg-transparent lg:overflow-visible lg:p-0'
                      : 'hidden lg:block'
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <h2 className="text-sm font-semibold text-[#1C1917]">
                      书籍结构解析与书架导入
                    </h2>
                    {selectedBookTitle && (
                      <span className="text-xs font-mono text-[#78716C] truncate max-w-[65%]">
                        {selectedBookTitle}
                      </span>
                    )}
                  </div>
                  <BookDetailWorkspace
                    connector={activeConnector}
                    requestedTitle={selectedBookTitle}
                    bookResponse={bookResponse}
                    loading={bookLoading}
                    error={bookError}
                    onSelectBookTitle={(nextTitle) =>
                      void loadStructuredBook(nextTitle)
                    }
                    onRetryBook={() => {
                      if (selectedBookTitle) {
                        void loadStructuredBook(selectedBookTitle);
                      }
                    }}
                    onBackMobile={() => setMobileDetailOpen(false)}
                    onSavedToShelf={handleBookImportedOrUpdated}
                    onOpenLocalBook={(savedBook) => {
                      setMobileDetailOpen(false);
                      setSelectedLocalBook(savedBook);
                      setActiveTab('shelf');
                    }}
                  />
                </div>
              </div>
                </>
              )}
            </div>
          ) : activeTab === 'clipper' ? (
            <CustomWebBrowserWorkspace
              existingBooks={localBooks}
              onSavedToShelf={handleBookImportedOrUpdated}
              onOpenLocalBook={(savedBook) => {
                setSelectedLocalBook(savedBook);
                setActiveTab('shelf');
              }}
            />
          ) : (
            <>
              <DiagnosticPanel
                report={diagReport}
                keyword={diagKeyword}
                isRunning={diagRunning}
                onKeywordChange={setDiagKeyword}
                onRunTest={() => void runConnectionDiagnostics()}
              />

              {/* Phase 1 Real Search Results + Single Page Verification Split */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#1C1917]">
                      真实搜索结果
                    </h2>
                    <span className="text-xs text-[#78716C]">
                      点击条目验证 /api/wikisource/page
                    </span>
                  </div>
                  <SearchResultsList
                    response={diagReport.searchResponse}
                    loading={diagRunning}
                    error={diagReport.error}
                    selectedTitle={diagSelectedTitle}
                    onSelectResult={handleDiagResultSelect}
                    onPageChange={(nextOffset) => void handleDiagPageChange(nextOffset)}
                    emptyPrompt="点击上方「测试维基文库连接」，默认检索《红楼梦》并展示真实返回结果。"
                  />
                </div>

                <div
                  className={`lg:col-span-7 ${
                    mobileDiagReaderOpen
                      ? 'fixed inset-0 z-30 bg-[#FAF8F4] overflow-y-auto p-4 pb-20 lg:static lg:inset-auto lg:z-auto lg:bg-transparent lg:overflow-visible lg:p-0'
                      : 'hidden lg:block'
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <h2 className="text-sm font-semibold text-[#1C1917]">
                      单页正文获取验证
                    </h2>
                    {diagSelectedTitle && (
                      <span className="text-xs font-mono text-[#78716C] truncate max-w-[60%]">
                        {diagSelectedTitle}
                      </span>
                    )}
                  </div>
                  <PageContentViewer
                    requestedTitle={diagSelectedTitle}
                    response={diagPageResponse}
                    loading={diagPageLoading}
                    error={diagPageError}
                    onSelectTitle={(nextTitle) => void loadDiagPageContent(nextTitle)}
                    onRetry={() => {
                      if (diagSelectedTitle) void loadDiagPageContent(diagSelectedTitle);
                    }}
                    onCloseMobile={() => setMobileDiagReaderOpen(false)}
                  />
                </div>
              </div>
            </>
          )}
        </main>
      </div>

      {/* Local EPUB / TXT Import Modal */}
      <LocalImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImported={(saved) => {
          handleBookImportedOrUpdated(saved);
          setSelectedLocalBook(saved);
          setActiveTab('shelf');
        }}
      />

      {/* Mobile Compact Bottom Navigation */}
      <nav
        aria-label="移动端底部导航"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 h-14 bg-white border-t border-[#E6E1D8] grid grid-cols-4"
      >
        <button
          type="button"
          onClick={() => {
            setMobileDetailOpen(false);
            setMobileDiagReaderOpen(false);
            setSelectedLocalBook(null);
            setActiveTab('shelf');
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
            activeTab === 'shelf' ? 'text-[#1E3A5F]' : 'text-[#78716C]'
          }`}
        >
          <BookMarked className="w-4 h-4" aria-hidden="true" />
          <span>书架</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMobileDetailOpen(false);
            setMobileDiagReaderOpen(false);
            setActiveTab('catalog');
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
            activeTab === 'catalog' ? 'text-[#1E3A5F]' : 'text-[#78716C]'
          }`}
        >
          <Search className="w-4 h-4" aria-hidden="true" />
          <span>书源</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMobileDetailOpen(false);
            setMobileDiagReaderOpen(false);
            setActiveTab('clipper');
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
            activeTab === 'clipper' ? 'text-[#1E3A5F]' : 'text-[#78716C]'
          }`}
        >
          <Link2 className="w-4 h-4" aria-hidden="true" />
          <span>网页</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMobileDetailOpen(false);
            setMobileDiagReaderOpen(false);
            setActiveTab('diagnostics');
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
            activeTab === 'diagnostics' ? 'text-[#1E3A5F]' : 'text-[#78716C]'
          }`}
        >
          <Activity className="w-4 h-4" aria-hidden="true" />
          <span>诊断</span>
        </button>
      </nav>
    </div>
  );
}
