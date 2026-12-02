import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Search,
} from 'lucide-react';
import { DiagnosticPanel } from './components/DiagnosticPanel';
import { PageContentViewer } from './components/PageContentViewer';
import { SearchResultsList } from './components/SearchResultsList';
import {
  checkFunctionsHealth,
  fetchWikisourcePage,
  searchWikisource,
  WikisourceClientError,
} from './services/wikisourceClient';
import type {
  DetailedApiError,
  DiagnosticReport,
  WikisourcePageResponse,
  WikisourceSearchResponse,
  WikisourceSearchResult,
} from './types/wikisource';

type ActiveTab = 'diagnostics' | 'search';

const DEFAULT_TEST_KEYWORD = '红楼梦';
const QUICK_KEYWORDS = ['红楼梦', '论语', '史记', '唐诗三百首'];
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
  const [activeTab, setActiveTab] = useState<ActiveTab>('diagnostics');

  // Phase 1 Diagnostics state
  const [diagKeyword, setDiagKeyword] = useState(DEFAULT_TEST_KEYWORD);
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagReport, setDiagReport] = useState<DiagnosticReport>(createInitialReport);

  // Live Search tab state
  const [searchInput, setSearchInput] = useState(DEFAULT_TEST_KEYWORD);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<DetailedApiError | null>(null);
  const [searchResponse, setSearchResponse] =
    useState<WikisourceSearchResponse | null>(null);

  // Page content preview state (shared across diagnostics results and search results)
  const [selectedTitle, setSelectedTitle] = useState<string | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState<DetailedApiError | null>(null);
  const [pageResponse, setPageResponse] =
    useState<WikisourcePageResponse | null>(null);
  const [mobileReaderOpen, setMobileReaderOpen] = useState(false);

  const pageAbortRef = useRef<AbortController | null>(null);
  const diagAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      pageAbortRef.current?.abort();
      diagAbortRef.current?.abort();
      searchAbortRef.current?.abort();
    };
  }, []);

  const loadPageContent = useCallback(async (title: string) => {
    const cleanTitle = title.trim();
    if (!cleanTitle) return;

    pageAbortRef.current?.abort();
    const controller = new AbortController();
    pageAbortRef.current = controller;

    setSelectedTitle(cleanTitle);
    setPageLoading(true);
    setPageError(null);
    setMobileReaderOpen(true);

    try {
      const res = await fetchWikisourcePage(cleanTitle, controller.signal);
      if (controller.signal.aborted) return;
      setPageResponse(res);
    } catch (err) {
      if (controller.signal.aborted) return;
      setPageResponse(null);
      setPageError(toDetailedError(err));
    } finally {
      if (!controller.signal.aborted) {
        setPageLoading(false);
      }
    }
  }, []);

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

    // Step 1: Verify Pages Functions health endpoint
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

    // Step 2: Execute real search against zh.wikisource.org through Pages Functions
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

      // Sync latest real search response to the Search tab as well for seamless browsing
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

  const executeSearch = useCallback(async (query: string, offset = 0) => {
    const cleanQuery = query.trim();
    if (!cleanQuery) return;

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    setSearchLoading(true);
    setSearchError(null);

    try {
      const res = await searchWikisource(cleanQuery, {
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
  }, []);

  const handleSelectSearchResult = useCallback(
    (item: WikisourceSearchResult) => {
      void loadPageContent(item.title);
    },
    [loadPageContent],
  );

  const handleSearchFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSearch(searchInput, 0);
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

          <button
            type="button"
            onClick={() => setActiveTab('search')}
            className={`w-full flex items-center gap-2.5 px-3.5 min-h-[42px] text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'search'
                ? 'bg-white text-[#1E3A5F] border border-[#E6E1D8]'
                : 'text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE6]/70'
            }`}
          >
            <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>维基文库检索</span>
          </button>
        </nav>

        <div className="p-5 border-t border-[#E6E1D8] space-y-1.5 text-xs text-[#78716C] leading-relaxed">
          <p className="font-medium text-[#44403C]">当前阶段：阶段一</p>
          <p>
            仅启用 Cloudflare Pages Functions 代理与中文维基文库连接验证。本地书架与阅读器将在验证通过后按阶段接入。
          </p>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col pb-16 lg:pb-0">
        {/* Clean 3-Zone Top Bar */}
        <header className="sticky top-0 z-20 bg-[#FAF8F4]/95 backdrop-blur-xs border-b border-[#E6E1D8] px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookOpen
              className="w-4 h-4 text-[#1E3A5F] lg:hidden shrink-0"
              aria-hidden="true"
            />
            <h1 className="font-serif text-base sm:text-lg font-semibold text-[#1C1917] truncate">
              {activeTab === 'diagnostics' ? '网络连接诊断' : '中文维基文库检索'}
            </h1>
          </div>

          <button
            type="button"
            disabled={diagRunning}
            onClick={() => {
              setActiveTab('diagnostics');
              void runConnectionDiagnostics();
            }}
            className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
          >
            <span>{diagRunning ? '检测中…' : '测试维基文库连接'}</span>
          </button>
        </header>

        <main className="flex-1 w-full max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          {activeTab === 'diagnostics' ? (
            <>
              <DiagnosticPanel
                report={diagReport}
                keyword={diagKeyword}
                isRunning={diagRunning}
                onKeywordChange={setDiagKeyword}
                onRunTest={() => void runConnectionDiagnostics()}
              />

              {/* Real Search Results + Live Page Content Verification Split */}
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
                    selectedTitle={selectedTitle}
                    onSelectResult={handleSelectSearchResult}
                    onPageChange={(nextOffset) => void handleDiagPageChange(nextOffset)}
                    emptyPrompt="点击上方「测试维基文库连接」，默认检索《红楼梦》并展示真实返回结果。"
                  />
                </div>

                <div
                  className={`lg:col-span-7 ${
                    mobileReaderOpen
                      ? 'fixed inset-0 z-30 bg-[#FAF8F4] overflow-y-auto p-4 pb-20 lg:static lg:inset-auto lg:z-auto lg:bg-transparent lg:overflow-visible lg:p-0'
                      : 'hidden lg:block'
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <h2 className="text-sm font-semibold text-[#1C1917]">
                      页面正文获取验证
                    </h2>
                    {selectedTitle && (
                      <span className="text-xs font-mono text-[#78716C] truncate max-w-[60%]">
                        {selectedTitle}
                      </span>
                    )}
                  </div>
                  <PageContentViewer
                    requestedTitle={selectedTitle}
                    response={pageResponse}
                    loading={pageLoading}
                    error={pageError}
                    onSelectTitle={(nextTitle) => void loadPageContent(nextTitle)}
                    onRetry={() => {
                      if (selectedTitle) void loadPageContent(selectedTitle);
                    }}
                    onCloseMobile={() => setMobileReaderOpen(false)}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-6">
              {/* Search Bar Section */}
              <section
                aria-label="维基文库关键词搜索"
                className="bg-white border border-[#E6E1D8] rounded-lg p-5 space-y-3.5"
              >
                <form
                  onSubmit={handleSearchFormSubmit}
                  className="flex flex-col sm:flex-row gap-2.5"
                >
                  <label htmlFor="wikisource-search-input" className="sr-only">
                    输入书名、篇名或关键词
                  </label>
                  <div className="relative flex-1">
                    <Search
                      className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      id="wikisource-search-input"
                      type="search"
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="输入书名、篇名或关键词（如：红楼梦、论语、史记）"
                      maxLength={120}
                      className="w-full pl-10 pr-4 min-h-[44px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white transition-colors"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={searchLoading}
                    className="px-6 min-h-[44px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
                  >
                    {searchLoading ? '检索中…' : '检索中文维基文库'}
                  </button>
                </form>

                <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C]">
                  <span>常用测试词：</span>
                  {QUICK_KEYWORDS.map((word) => (
                    <button
                      key={word}
                      type="button"
                      onClick={() => {
                        setSearchInput(word);
                        void executeSearch(word, 0);
                      }}
                      className="px-2.5 py-1 text-xs font-medium text-[#44403C] bg-[#F5F2EB] hover:bg-[#EAE5DA] hover:text-[#1C1917] rounded transition-colors whitespace-nowrap"
                    >
                      {word}
                    </button>
                  ))}
                </div>
              </section>

              {/* Results + Content Reader Split */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-5">
                  <SearchResultsList
                    response={searchResponse}
                    loading={searchLoading}
                    error={searchError}
                    selectedTitle={selectedTitle}
                    onSelectResult={handleSelectSearchResult}
                    onPageChange={(nextOffset) =>
                      void executeSearch(
                        searchResponse?.query || searchInput,
                        nextOffset,
                      )
                    }
                    emptyPrompt="输入关键词并点击检索，通过 Pages Functions 获取中文维基文库真实条目。"
                  />
                </div>

                <div
                  className={`lg:col-span-7 ${
                    mobileReaderOpen
                      ? 'fixed inset-0 z-30 bg-[#FAF8F4] overflow-y-auto p-4 pb-20 lg:static lg:inset-auto lg:z-auto lg:bg-transparent lg:overflow-visible lg:p-0'
                      : 'hidden lg:block'
                  }`}
                >
                  <PageContentViewer
                    requestedTitle={selectedTitle}
                    response={pageResponse}
                    loading={pageLoading}
                    error={pageError}
                    onSelectTitle={(nextTitle) => void loadPageContent(nextTitle)}
                    onRetry={() => {
                      if (selectedTitle) void loadPageContent(selectedTitle);
                    }}
                    onCloseMobile={() => setMobileReaderOpen(false)}
                  />
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Compact Bottom Navigation */}
      <nav
        aria-label="移动端底部导航"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 h-14 bg-white border-t border-[#E6E1D8] grid grid-cols-2"
      >
        <button
          type="button"
          onClick={() => {
            setMobileReaderOpen(false);
            setActiveTab('diagnostics');
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
            activeTab === 'diagnostics' ? 'text-[#1E3A5F]' : 'text-[#78716C]'
          }`}
        >
          <Activity className="w-4 h-4" aria-hidden="true" />
          <span>网络诊断</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMobileReaderOpen(false);
            setActiveTab('search');
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
            activeTab === 'search' ? 'text-[#1E3A5F]' : 'text-[#78716C]'
          }`}
        >
          <Search className="w-4 h-4" aria-hidden="true" />
          <span>维基文库检索</span>
        </button>
      </nav>
    </div>
  );
}
