import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookMarked,
  BookOpen,
  Check,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import type { LocalBookRecord } from '../library/types';
import { fetchNlcBookDetail, isSafeNlcUrl } from '../services/nlcClient';
import {
  fetchOpenLibraryWork,
  isSafeOpenLibraryUrl,
} from '../services/openLibraryClient';
import {
  searchAllReadableBooks,
  type UnifiedReadableItem,
  type UnifiedReadableSearchResult,
  type UnifiedReadingMode,
} from '../services/unifiedSearch';
import { WikisourceClientError } from '../services/wikisourceClient';
import {
  buildNlcLocalBookId,
  saveNlcCatalogToShelf,
} from '../sources/nlcProvider';
import {
  buildOpenLibraryLocalBookId,
  saveOpenLibraryToShelf,
} from '../sources/openLibraryProvider';
import { DEFAULT_BOOK_SOURCE_ID, getBookSource } from '../sources/registry';
import { getBook } from '../storage/libraryDb';
import type { NlcCatalogDetail } from '../types/nlc';
import type { OpenLibraryWorkDetail } from '../types/openLibrary';
import type {
  DetailedApiError,
  WikisourceBookResponse,
} from '../types/wikisource';
import { BookDetailWorkspace } from './BookDetailWorkspace';

interface UnifiedReadableSearchWorkspaceProps {
  localBooks: LocalBookRecord[];
  onSavedToShelf: (book: LocalBookRecord) => void;
  onOpenLocalBook: (book: LocalBookRecord) => void;
  onOpenInCustomBrowser: (url: string) => void;
}

type ReadingModeFilter = 'all' | UnifiedReadingMode;

const READING_MODE_TABS: Array<{ id: ReadingModeFilter; label: string }> = [
  { id: 'all', label: '全部结果' },
  { id: 'in_app_fulltext', label: '站内直读' },
  { id: 'web_discovery', label: '全网结果' },
  { id: 'official_online_read', label: '国图在线' },
  { id: 'open_public_ebook', label: '公开域全本' },
  { id: 'local_offline', label: '本机书架' },
];

function getReadingModeTone(mode: UnifiedReadingMode): string {
  switch (mode) {
    case 'local_offline':
      return 'text-[#15803D]';
    case 'in_app_fulltext':
      return 'text-[#1E3A5F]';
    case 'open_public_ebook':
      return 'text-[#15803D]';
    case 'official_online_read':
      return 'text-[#1E3A5F]';
    case 'web_discovery':
      return 'text-[#9A3412]';
  }
}

function isSafeWebUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function toWikisourceDetailedError(err: unknown): DetailedApiError {
  if (err instanceof WikisourceClientError) {
    return err.info;
  }
  return {
    stage: 'unknown',
    stageLabel: '未知请求阶段',
    code: 'UNEXPECTED_CLIENT_ERROR',
    message: err instanceof Error ? err.message : '加载书籍正文失败。',
    detail: null,
    httpStatus: null,
    upstreamStatus: null,
    clientDurationMs: 0,
    timestamp: new Date().toISOString(),
  };
}

export function UnifiedReadableSearchWorkspace({
  localBooks,
  onSavedToShelf,
  onOpenLocalBook,
  onOpenInCustomBrowser,
}: UnifiedReadableSearchWorkspaceProps) {
  const wikisourceConnector = useMemo(
    () => getBookSource(DEFAULT_BOOK_SOURCE_ID),
    [],
  );

  const [queryInput, setQueryInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] =
    useState<UnifiedReadableSearchResult | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [modeFilter, setModeFilter] = useState<ReadingModeFilter>('all');

  const [selectedItem, setSelectedItem] = useState<UnifiedReadableItem | null>(
    null,
  );
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  // Wikisource detail state
  const [wsRequestedTitle, setWsRequestedTitle] = useState<string | null>(null);
  const [wsLoading, setWsLoading] = useState(false);
  const [wsError, setWsError] = useState<DetailedApiError | null>(null);
  const [wsResponse, setWsResponse] = useState<WikisourceBookResponse | null>(
    null,
  );

  // NLC detail state
  const [nlcLoading, setNlcLoading] = useState(false);
  const [nlcError, setNlcError] = useState<string | null>(null);
  const [nlcDetail, setNlcDetail] = useState<NlcCatalogDetail | null>(null);

  // Open Library detail state
  const [olLoading, setOlLoading] = useState(false);
  const [olDetail, setOlDetail] = useState<OpenLibraryWorkDetail | null>(null);

  // Local shelf status for NLC / Open Library selected item
  const [savedLocalBook, setSavedLocalBook] = useState<LocalBookRecord | null>(
    null,
  );
  const [savingToShelf, setSavingToShelf] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      detailAbortRef.current?.abort();
    };
  }, []);

  const runUnifiedSearch = useCallback(
    async (rawQuery: string) => {
      const clean = rawQuery.trim();
      if (!clean) return;

      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setSearching(true);
      setSearchError(null);
      setModeFilter('all');

      try {
        const res = await searchAllReadableBooks(
          clean,
          localBooks,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setSearchResult(res);
      } catch (err) {
        if (controller.signal.aborted) return;
        setSearchResult(null);
        setSearchError(
          err instanceof Error ? err.message : '跨平台检索失败，请稍后重试。',
        );
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    },
    [localBooks],
  );

  const loadWikisourceBook = useCallback(
    async (title: string) => {
      const clean = title.trim();
      if (!clean) return;

      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;

      setWsRequestedTitle(clean);
      setWsLoading(true);
      setWsError(null);
      setWsResponse(null);

      try {
        const res = await wikisourceConnector.getBookDetail(
          clean,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setWsResponse(res);
      } catch (err) {
        if (controller.signal.aborted) return;
        setWsError(toWikisourceDetailedError(err));
      } finally {
        if (!controller.signal.aborted) {
          setWsLoading(false);
        }
      }
    },
    [wikisourceConnector],
  );

  const loadNlcDetail = useCallback(async (item: UnifiedReadableItem) => {
    const nlc = item.nlcItem;
    if (!nlc) return;

    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setNlcLoading(true);
    setNlcError(null);
    setNlcDetail(null);
    setSavedLocalBook(null);
    setSaveFeedback(null);

    const existingId = buildNlcLocalBookId({
      searchType: nlc.searchType,
      indexName: nlc.indexName,
      fid: nlc.fid,
    });
    void getBook(existingId)
      .then((found) => {
        if (!controller.signal.aborted && found) {
          setSavedLocalBook(found);
        }
      })
      .catch(() => {});

    try {
      const res = await fetchNlcBookDetail(
        {
          searchType: nlc.searchType,
          showType: nlc.showType,
          indexName: nlc.indexName,
          fid: nlc.fid,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setNlcDetail(res.book);
    } catch (err) {
      if (controller.signal.aborted) return;
      setNlcError(
        err instanceof Error
          ? err.message
          : '无法加载国家图书馆书目详情，可直接前往官方链接查看。',
      );
    } finally {
      if (!controller.signal.aborted) {
        setNlcLoading(false);
      }
    }
  }, []);

  const loadOpenLibraryDetail = useCallback(
    async (item: UnifiedReadableItem) => {
      const ol = item.openLibraryItem;
      if (!ol) return;

      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;

      setOlLoading(true);
      setOlDetail(null);
      setSavedLocalBook(null);
      setSaveFeedback(null);

      void getBook(buildOpenLibraryLocalBookId(ol.workId))
        .then((found) => {
          if (!controller.signal.aborted && found) {
            setSavedLocalBook(found);
          }
        })
        .catch(() => {});

      try {
        const res = await fetchOpenLibraryWork(ol.workId, controller.signal);
        if (controller.signal.aborted) return;
        setOlDetail(res.work);
      } catch {
        // Non-blocking: search result already contains full bibliographic & reading link info
      } finally {
        if (!controller.signal.aborted) {
          setOlLoading(false);
        }
      }
    },
    [],
  );

  const handleSelectItem = useCallback(
    (item: UnifiedReadableItem) => {
      if (item.sourceId === 'local' && item.localBook) {
        onOpenLocalBook(item.localBook);
        return;
      }

      setSelectedItem(item);
      setMobileDetailOpen(true);

      if (item.sourceId === 'wikisource' && item.wikisourceItem) {
        void loadWikisourceBook(item.wikisourceItem.title);
      } else if (
        (item.sourceId === 'nlc-guji' || item.sourceId === 'nlc-minguo') &&
        item.nlcItem
      ) {
        void loadNlcDetail(item);
      } else if (item.sourceId === 'openlibrary' && item.openLibraryItem) {
        void loadOpenLibraryDetail(item);
      }
    },
    [
      loadNlcDetail,
      loadOpenLibraryDetail,
      loadWikisourceBook,
      onOpenLocalBook,
    ],
  );

  const handleSaveNlcToShelf = async () => {
    if (!nlcDetail || savingToShelf) return;
    setSavingToShelf(true);
    setSaveFeedback(null);
    try {
      const saved = await saveNlcCatalogToShelf(nlcDetail);
      setSavedLocalBook(saved);
      onSavedToShelf(saved);
      setSaveFeedback('已收藏到本地书架');
    } catch (err) {
      setSaveFeedback(
        err instanceof Error ? err.message : '收藏失败，请重试。',
      );
    } finally {
      setSavingToShelf(false);
    }
  };

  const handleSaveOpenLibraryToShelf = async () => {
    if (!selectedItem?.openLibraryItem || savingToShelf) return;
    setSavingToShelf(true);
    setSaveFeedback(null);
    try {
      const saved = await saveOpenLibraryToShelf(
        selectedItem.openLibraryItem,
        olDetail,
      );
      setSavedLocalBook(saved);
      onSavedToShelf(saved);
      setSaveFeedback('已收藏到本地书架');
    } catch (err) {
      setSaveFeedback(
        err instanceof Error ? err.message : '收藏失败，请重试。',
      );
    } finally {
      setSavingToShelf(false);
    }
  };

  const modeCounts = useMemo(() => {
    const counts: Record<ReadingModeFilter, number> = {
      all: 0,
      local_offline: 0,
      in_app_fulltext: 0,
      official_online_read: 0,
      open_public_ebook: 0,
      web_discovery: 0,
    };
    if (!searchResult) return counts;
    counts.all = searchResult.items.length;
    for (const item of searchResult.items) {
      counts[item.readingMode] += 1;
    }
    return counts;
  }, [searchResult]);

  const filteredItems = useMemo(() => {
    if (!searchResult) return [];
    if (modeFilter === 'all') return searchResult.items;
    return searchResult.items.filter((item) => item.readingMode === modeFilter);
  }, [modeFilter, searchResult]);

  const failedSources = useMemo(
    () => (searchResult ? searchResult.sourceStatuses.filter((s) => !s.ok) : []),
    [searchResult],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runUnifiedSearch(queryInput);
  };

  return (
    <div className="space-y-6">
      {/* Top Unified Search Card */}
      <section
        aria-label="一键搜可读正文"
        className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-serif text-lg font-semibold text-[#1C1917] flex items-center gap-2">
            <Sparkles
              className="w-4 h-4 text-[#1E3A5F] shrink-0"
              aria-hidden="true"
            />
            <span>一键搜全本</span>
          </h2>
          <span className="text-xs text-[#78716C]">
            同时搜索本地书架、公开图书馆与全网网页
          </span>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <label htmlFor="unified-readable-search-input" className="sr-only">
            输入书名或作者一键搜索可阅读正文的书籍
          </label>
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="unified-readable-search-input"
              type="search"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="输入书名或作者（如：红楼梦、论语、史记、Pride and Prejudice）"
              maxLength={120}
              className="w-full pl-10 pr-4 min-h-[44px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={searching || !queryInput.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-6 min-h-[44px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
          >
            {searching ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>多源搜索中…</span>
              </>
            ) : (
              <span>一键搜全本</span>
            )}
          </button>
        </form>

        {/* Unboxed Multi-Source Summary Strip */}
        {searchResult && !searching && (
          <div className="pt-3 border-t border-[#ECE7DE] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#57534E] tabular-nums">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-[#1C1917]">
                  「{searchResult.query}」共找到 {searchResult.items.length} 条可读资源
                </span>
                {searchResult.sourceStatuses.map((st) => (
                  <span key={st.sourceId} className="inline-flex items-center gap-1">
                    <span className="text-[#D6D0C4]" aria-hidden="true">
                      ·
                    </span>
                    <span className={st.ok ? 'text-[#57534E]' : 'text-[#B45309]'}>
                      {st.label.replace(/（.*?）/g, '')}{' '}
                      {st.ok ? st.count : '暂不可用'}
                    </span>
                  </span>
                ))}
              </div>
              <span className="font-mono text-[#78716C]">
                并行耗时 {searchResult.totalDurationMs} ms
              </span>
            </div>

            {failedSources.length > 0 && (
              <p className="text-xs text-[#B45309]">
                部分书源本次响应超时或受限（
                {failedSources.map((s) => s.label).join('、')}
                ），已为您保留其余可用书源的真实可读结果。
              </p>
            )}

            {/* Reading-mode Filter Strip */}
            <div
              role="tablist"
              aria-label="按阅读方式筛选"
              className="flex flex-wrap items-center gap-1.5"
            >
              {READING_MODE_TABS.map((tab) => {
                const count = modeCounts[tab.id];
                if (tab.id !== 'all' && count === 0) return null;
                const active = modeFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setModeFilter(tab.id)}
                    className={`px-3 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                      active
                        ? 'bg-[#1E3A5F] text-white'
                        : 'bg-[#F5F2EB] text-[#44403C] hover:bg-[#EAE5DA] hover:text-[#1C1917]'
                    }`}
                  >
                    {tab.label} ({count})
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Error State */}
      {searchError && (
        <div
          role="alert"
          className="bg-white border border-[#E6E1D8] rounded-lg p-5 flex items-start gap-3 text-sm text-[#991B1B]"
        >
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-medium">一键搜索失败</p>
            <p className="text-xs text-[#57534E]">{searchError}</p>
          </div>
        </div>
      )}

      {/* Results Split View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Unified Readable Results List */}
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#1C1917]">
              可阅读正文结果
            </h3>
            <span className="text-xs text-[#78716C] tabular-nums">
              {searchResult
                ? `显示 ${filteredItems.length} 条`
                : '优先展示可站内直读与免费全本'}
            </span>
          </div>

          {searching ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg p-10 flex flex-col items-center justify-center gap-3 text-center">
              <Loader2
                className="w-5 h-5 animate-spin text-[#1E3A5F]"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="text-sm font-medium text-[#1C1917]">
                  正在并行搜索所有可读书源…
                </p>
                <p className="text-xs text-[#78716C]">
                  同时检索本地书架、维基文库、国家图书馆免费馆藏与 Open Library 公开域全本
                </p>
              </div>
            </div>
          ) : !searchResult ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-14 text-center space-y-2.5">
              <BookOpen
                className="w-8 h-8 mx-auto text-[#A8A29E]"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-[#1C1917]">
                输入书名或作者开始搜索
              </p>
              <p className="text-xs text-[#78716C] leading-relaxed max-w-sm mx-auto">
                同时检索本地书架、公开图书馆与全网网页，并按相关度排序展示。
              </p>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-12 text-center space-y-2">
              <p className="text-sm font-medium text-[#1C1917]">
                未找到符合条件的公开可读正文
              </p>
              <p className="text-xs text-[#78716C] leading-relaxed">
                现代受版权保护图书可能仅收录书目信息；您可切换上方单个平台查看馆藏目录，或通过「导入 EPUB / TXT」阅读本地合法电子书。
              </p>
            </div>
          ) : (
            <ul className="bg-white border border-[#E6E1D8] rounded-lg divide-y divide-[#ECE7DE]">
              {filteredItems.map((item) => {
                const isSelected = selectedItem?.id === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectItem(item)}
                      className={`w-full text-left px-4 py-3.5 transition-colors space-y-1.5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1E3A5F] ${
                        isSelected
                          ? 'bg-[#F5F2EB]'
                          : 'hover:bg-[#FAF8F4]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <span className="font-serif text-sm sm:text-base font-semibold text-[#1C1917] leading-snug">
                          {item.title}
                        </span>
                        <span className="text-xs font-medium text-[#1E3A5F] whitespace-nowrap shrink-0 mt-0.5">
                          {item.sourceId === 'local'
                            ? '立即阅读'
                            : item.sourceId === 'wikisource'
                              ? '读正文'
                              : item.sourceId === 'web'
                                ? '打开网页'
                                : '查看入口'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                        <span
                          className={`font-medium ${getReadingModeTone(item.readingMode)}`}
                        >
                          {item.readingModeLabel}
                        </span>
                        <span className="text-[#D6D0C4]" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-[#78716C]">{item.sourceLabel}</span>
                      </div>

                      {(item.authorDisplay || item.metaLine) && (
                        <p className="text-xs text-[#57534E] line-clamp-1">
                          {[item.authorDisplay, item.metaLine]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}

                      {item.snippet && (
                        <p className="text-xs text-[#78716C] line-clamp-2 leading-relaxed">
                          {item.snippet}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right: Context-Aware Reader / Reading Entry Workspace */}
        <div
          className={`lg:col-span-7 ${
            mobileDetailOpen
              ? 'fixed inset-0 z-30 bg-[#FAF8F4] overflow-y-auto p-4 pb-20 lg:static lg:inset-auto lg:z-auto lg:bg-transparent lg:overflow-visible lg:p-0'
              : 'hidden lg:block'
          }`}
        >
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-[#1C1917]">
              {selectedItem?.sourceId === 'wikisource'
                ? '站内正文阅读与离线收藏'
                : selectedItem?.sourceId === 'web'
                  ? '全网搜索结果预览'
                  : '官方阅读入口与书目详情'}
            </h3>
            {selectedItem && (
              <span className="text-xs text-[#78716C] truncate max-w-[60%]">
                {selectedItem.sourceLabel}
              </span>
            )}
          </div>

          {!selectedItem ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-20 text-center space-y-2.5">
              <BookOpen
                className="w-8 h-8 mx-auto text-[#A8A29E]"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-[#1C1917]">
                在左侧任选一本书即可开始阅读
              </p>
              <p className="text-xs text-[#78716C] max-w-md mx-auto leading-relaxed">
                维基文库典籍可直接在右侧展开章节并阅读正文、一键存离线；国家图书馆与 Open Library 公开域全本将展示官方免费阅览入口并支持收藏到书架。
              </p>
            </div>
          ) : selectedItem.sourceId === 'wikisource' ? (
            <BookDetailWorkspace
              connector={wikisourceConnector}
              requestedTitle={wsRequestedTitle}
              bookResponse={wsResponse}
              loading={wsLoading}
              error={wsError}
              onSelectBookTitle={(nextTitle) => void loadWikisourceBook(nextTitle)}
              onRetryBook={() => {
                if (wsRequestedTitle) {
                  void loadWikisourceBook(wsRequestedTitle);
                }
              }}
              onBackMobile={() => setMobileDetailOpen(false)}
              onSavedToShelf={onSavedToShelf}
              onOpenLocalBook={(savedBook) => {
                setMobileDetailOpen(false);
                onOpenLocalBook(savedBook);
              }}
            />
          ) : selectedItem.sourceId === 'nlc-guji' ||
            selectedItem.sourceId === 'nlc-minguo' ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-5">
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="lg:hidden inline-flex items-center gap-1.5 text-xs font-medium text-[#1E3A5F]"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>返回搜索结果</span>
              </button>

              {nlcLoading ? (
                <div className="py-12 flex items-center justify-center gap-2.5 text-sm text-[#57534E]">
                  <Loader2
                    className="w-4 h-4 animate-spin text-[#1E3A5F]"
                    aria-hidden="true"
                  />
                  <span>正在加载国家图书馆官方阅览入口与馆藏详情…</span>
                </div>
              ) : nlcError ? (
                <div className="space-y-4">
                  <div className="space-y-1">
                    <h4 className="font-serif text-xl font-semibold text-[#1C1917]">
                      {selectedItem.title}
                    </h4>
                    <p className="text-xs text-[#991B1B]">{nlcError}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void loadNlcDetail(selectedItem)}
                      className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium text-[#1C1917] bg-[#F5F2EB] hover:bg-[#EAE5DA] rounded-md transition-colors whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>重试加载详情</span>
                    </button>
                    {selectedItem.nlcItem &&
                      isSafeNlcUrl(selectedItem.nlcItem.detailUrl) && (
                        <a
                          href={selectedItem.nlcItem.detailUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
                        >
                          <ExternalLink
                            className="w-3.5 h-3.5"
                            aria-hidden="true"
                          />
                          <span>直接前往国家图书馆查看</span>
                        </a>
                      )}
                  </div>
                </div>
              ) : nlcDetail ? (
                <div className="space-y-5">
                  <div className="space-y-1.5">
                    <p
                      className={`text-xs font-medium ${
                        nlcDetail.accessType === 'auth_required'
                          ? 'text-[#B45309]'
                          : 'text-[#1E3A5F]'
                      }`}
                    >
                      {nlcDetail.channelLabel} · {nlcDetail.accessLabel}
                    </p>
                    <h4 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug">
                      {nlcDetail.title}
                    </h4>
                    {nlcDetail.authorDisplay && (
                      <p className="text-sm text-[#57534E]">
                        责任者：{nlcDetail.authorDisplay}
                      </p>
                    )}
                  </div>

                  {/* Primary Reading & Shelf Actions */}
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    {isSafeNlcUrl(nlcDetail.onlineReadUrl) && (
                      <a
                        href={nlcDetail.onlineReadUrl!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-5 min-h-[42px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
                      >
                        <ExternalLink className="w-4 h-4" aria-hidden="true" />
                        <span>立即打开国家图书馆官方在线阅览</span>
                      </a>
                    )}

                    {savedLocalBook ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileDetailOpen(false);
                          onOpenLocalBook(savedLocalBook);
                        }}
                        className="inline-flex items-center gap-1.5 px-4 min-h-[42px] text-sm font-medium text-[#15803D] bg-[#FAF8F4] border border-[#DDD6CA] hover:border-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                      >
                        <Check className="w-4 h-4" aria-hidden="true" />
                        <span>已在书架中（去查看）</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={savingToShelf}
                        onClick={() => void handleSaveNlcToShelf()}
                        className="inline-flex items-center gap-1.5 px-4 min-h-[42px] text-sm font-medium text-[#1C1917] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                      >
                        <BookMarked className="w-4 h-4" aria-hidden="true" />
                        <span>{savingToShelf ? '收藏中…' : '收藏书目到书架'}</span>
                      </button>
                    )}

                    {isSafeNlcUrl(nlcDetail.detailUrl) && (
                      <a
                        href={nlcDetail.detailUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-3 min-h-[42px] text-xs font-medium text-[#57534E] hover:text-[#1E3A5F] whitespace-nowrap"
                      >
                        <span>国图详情原页</span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  {saveFeedback && (
                    <p className="text-xs text-[#15803D]">{saveFeedback}</p>
                  )}

                  {nlcDetail.accessType === 'auth_required' && (
                    <p className="text-xs text-[#B45309] leading-relaxed">
                      提示：经核实该具体馆藏条目受版权或借阅政策限制（{nlcDetail.accessNote}），需在国图官方页面登录读者证或按馆藏规则阅览。
                    </p>
                  )}

                  {/* Metadata Grid */}
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 pt-4 border-t border-[#ECE7DE] text-xs">
                    {nlcDetail.publisher && (
                      <div>
                        <dt className="text-[#78716C]">出版者</dt>
                        <dd className="text-[#1C1917] mt-0.5">{nlcDetail.publisher}</dd>
                      </div>
                    )}
                    {nlcDetail.publicationDate && (
                      <div>
                        <dt className="text-[#78716C]">出版时间</dt>
                        <dd className="text-[#1C1917] mt-0.5">
                          {nlcDetail.publicationDate}
                        </dd>
                      </div>
                    )}
                    {nlcDetail.edition && (
                      <div>
                        <dt className="text-[#78716C]">版本项</dt>
                        <dd className="text-[#1C1917] mt-0.5">{nlcDetail.edition}</dd>
                      </div>
                    )}
                    {nlcDetail.holdings && (
                      <div>
                        <dt className="text-[#78716C]">馆藏信息</dt>
                        <dd className="text-[#1C1917] mt-0.5">{nlcDetail.holdings}</dd>
                      </div>
                    )}
                    {nlcDetail.callNumber && (
                      <div>
                        <dt className="text-[#78716C]">索书号 / 善本书号</dt>
                        <dd className="font-mono text-[#1C1917] mt-0.5">
                          {nlcDetail.callNumber}
                        </dd>
                      </div>
                    )}
                    {nlcDetail.physicalDescription && (
                      <div>
                        <dt className="text-[#78716C]">载体形态</dt>
                        <dd className="text-[#1C1917] mt-0.5">
                          {nlcDetail.physicalDescription}
                        </dd>
                      </div>
                    )}
                  </dl>

                  {nlcDetail.summary && (
                    <div className="pt-4 border-t border-[#ECE7DE] space-y-1">
                      <h5 className="text-xs font-semibold text-[#1C1917]">内容提要</h5>
                      <p className="text-xs sm:text-sm text-[#44403C] leading-relaxed">
                        {nlcDetail.summary}
                      </p>
                    </div>
                  )}

                  {/* Volume Direct Online Reading Links */}
                  {nlcDetail.volumes.length > 0 && (
                    <div className="pt-4 border-t border-[#ECE7DE] space-y-2.5">
                      <h5 className="text-xs font-semibold text-[#1C1917] tabular-nums">
                        分册在线影像入口（共 {nlcDetail.volumes.length} 册）
                      </h5>
                      <div className="flex flex-wrap gap-2">
                        {nlcDetail.volumes.slice(0, 24).map((vol, idx) =>
                          isSafeNlcUrl(vol.readUrl) ? (
                            <a
                              key={`${vol.label}-${idx}`}
                              href={vol.readUrl!}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1E3A5F] bg-[#F5F2EB] hover:bg-[#EAE5DA] rounded transition-colors whitespace-nowrap"
                            >
                              <span>{vol.label}</span>
                              <ExternalLink
                                className="w-3 h-3 shrink-0"
                                aria-hidden="true"
                              />
                            </a>
                          ) : (
                            <span
                              key={`${vol.label}-${idx}`}
                              className="px-3 py-1.5 text-xs text-[#78716C] bg-[#FAF8F4] border border-[#ECE7DE] rounded whitespace-nowrap"
                            >
                              {vol.label}
                            </span>
                          ),
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          ) : selectedItem.sourceId === 'openlibrary' &&
            selectedItem.openLibraryItem ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-5">
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="lg:hidden inline-flex items-center gap-1.5 text-xs font-medium text-[#1E3A5F]"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>返回搜索结果</span>
              </button>

              <div className="space-y-1.5">
                <p className="text-xs font-medium text-[#15803D]">
                  Open Library · 公开域全本（{selectedItem.openLibraryItem.accessLabel}）
                </p>
                <h4 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug">
                  {selectedItem.openLibraryItem.title}
                </h4>
                {selectedItem.openLibraryItem.subtitle && (
                  <p className="text-sm text-[#57534E]">
                    {selectedItem.openLibraryItem.subtitle}
                  </p>
                )}
                {selectedItem.openLibraryItem.authorDisplay && (
                  <p className="text-sm text-[#57534E]">
                    作者：{selectedItem.openLibraryItem.authorDisplay}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                {isSafeOpenLibraryUrl(
                  selectedItem.openLibraryItem.onlineReadUrl,
                ) && (
                  <a
                    href={selectedItem.openLibraryItem.onlineReadUrl!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-5 min-h-[42px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="w-4 h-4" aria-hidden="true" />
                    <span>前往官方免费阅读 / 下载 EPUB</span>
                  </a>
                )}

                {savedLocalBook ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileDetailOpen(false);
                      onOpenLocalBook(savedLocalBook);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 min-h-[42px] text-sm font-medium text-[#15803D] bg-[#FAF8F4] border border-[#DDD6CA] hover:border-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                  >
                    <Check className="w-4 h-4" aria-hidden="true" />
                    <span>已在书架中（去查看）</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={savingToShelf}
                    onClick={() => void handleSaveOpenLibraryToShelf()}
                    className="inline-flex items-center gap-1.5 px-4 min-h-[42px] text-sm font-medium text-[#1C1917] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                  >
                    <BookMarked className="w-4 h-4" aria-hidden="true" />
                    <span>{savingToShelf ? '收藏中…' : '收藏书目到书架'}</span>
                  </button>
                )}

                {isSafeOpenLibraryUrl(selectedItem.openLibraryItem.detailUrl) && (
                  <a
                    href={selectedItem.openLibraryItem.detailUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-3 min-h-[42px] text-xs font-medium text-[#57534E] hover:text-[#1E3A5F] whitespace-nowrap"
                  >
                    <span>Open Library 原页</span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                )}
              </div>

              {saveFeedback && (
                <p className="text-xs text-[#15803D]">{saveFeedback}</p>
              )}

              <p className="text-xs text-[#57534E] leading-relaxed">
                {selectedItem.openLibraryItem.accessNote}。在官方页面下载公开域 EPUB / TXT 后，也可以点击右上角「导入 EPUB / TXT」直接存入本机书架离线阅读。
              </p>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 pt-4 border-t border-[#ECE7DE] text-xs">
                {selectedItem.openLibraryItem.publisherDisplay && (
                  <div>
                    <dt className="text-[#78716C]">出版社</dt>
                    <dd className="text-[#1C1917] mt-0.5">
                      {selectedItem.openLibraryItem.publisherDisplay}
                    </dd>
                  </div>
                )}
                {(olDetail?.firstPublishDate ||
                  selectedItem.openLibraryItem.firstPublishYear) && (
                  <div>
                    <dt className="text-[#78716C]">首次出版时间</dt>
                    <dd className="text-[#1C1917] mt-0.5 tabular-nums">
                      {olDetail?.firstPublishDate ||
                        selectedItem.openLibraryItem.firstPublishYear}
                    </dd>
                  </div>
                )}
                {selectedItem.openLibraryItem.primaryIsbn && (
                  <div>
                    <dt className="text-[#78716C]">ISBN</dt>
                    <dd className="font-mono text-[#1C1917] mt-0.5">
                      {selectedItem.openLibraryItem.isbns
                        .slice(0, 2)
                        .join(' / ')}
                    </dd>
                  </div>
                )}
                {selectedItem.openLibraryItem.editionCount > 0 && (
                  <div>
                    <dt className="text-[#78716C]">收录版本数</dt>
                    <dd className="text-[#1C1917] mt-0.5 tabular-nums">
                      {selectedItem.openLibraryItem.editionCount} 个版本
                      {selectedItem.openLibraryItem.languages.length > 0
                        ? ` · 语言：${selectedItem.openLibraryItem.languages.join(', ')}`
                        : ''}
                    </dd>
                  </div>
                )}
              </dl>

              {olLoading ? (
                <div className="pt-3 border-t border-[#ECE7DE] flex items-center gap-2 text-xs text-[#78716C]">
                  <Loader2
                    className="w-3.5 h-3.5 animate-spin text-[#1E3A5F]"
                    aria-hidden="true"
                  />
                  <span>正在补充作品简介…</span>
                </div>
              ) : olDetail?.description ? (
                <div className="pt-4 border-t border-[#ECE7DE] space-y-1">
                  <h5 className="text-xs font-semibold text-[#1C1917]">作品简介</h5>
                  <p className="text-xs sm:text-sm text-[#44403C] leading-relaxed whitespace-pre-line">
                    {olDetail.description}
                  </p>
                </div>
              ) : null}
            </div>
          ) : selectedItem.sourceId === 'web' && selectedItem.webItem ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-5">
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="lg:hidden inline-flex items-center gap-1.5 text-xs font-medium text-[#1E3A5F]"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>返回搜索结果</span>
              </button>

              <div className="space-y-1.5">
                <p className="text-xs font-medium text-[#9A3412]">
                  全网检索 · {selectedItem.webItem.hostname}
                </p>
                <h4 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug">
                  {selectedItem.webItem.title}
                </h4>
                <p className="text-xs font-mono text-[#78716C] break-all">
                  {selectedItem.webItem.url}
                </p>
              </div>

              {selectedItem.webItem.snippet && (
                <p className="text-sm text-[#44403C] leading-relaxed">
                  {selectedItem.webItem.snippet}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                {isSafeWebUrl(selectedItem.webItem.url) && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileDetailOpen(false);
                        onOpenInCustomBrowser(selectedItem.webItem!.url);
                      }}
                      className="inline-flex items-center gap-1.5 px-5 min-h-[42px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
                    >
                      <BookOpen className="w-4 h-4" aria-hidden="true" />
                      <span>在内置浏览器打开阅读</span>
                    </button>

                    <a
                      href={selectedItem.webItem.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 min-h-[42px] text-sm font-medium text-[#1C1917] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                    >
                      <ExternalLink className="w-4 h-4" aria-hidden="true" />
                      <span>新标签页打开</span>
                    </a>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
