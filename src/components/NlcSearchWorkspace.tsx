import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookMarked,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Landmark,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  DEFAULT_BOOK_CATEGORIES,
  type LocalBookRecord,
} from '../library/types';
import {
  buildFallbackNlcPortals,
  fetchNlcBookDetail,
  isSafeNlcUrl,
  NlcClientError,
  searchNlcCatalog,
} from '../services/nlcClient';
import {
  ACCESS_POLICY_META,
  buildNlcLocalBookId,
  getNlcChannelDescriptor,
  NLC_CHANNELS_LIST,
  saveNlcCatalogToShelf,
} from '../sources/nlcProvider';
import { getBook } from '../storage/libraryDb';
import type {
  NlcCatalogDetail,
  NlcCatalogItem,
  NlcChannelId,
  NlcDetailedError,
  NlcDetailResponse,
  NlcOfficialPortal,
  NlcSearchResponse,
} from '../types/nlc';

interface NlcSearchWorkspaceProps {
  onSavedToShelf: (book: LocalBookRecord) => void;
  onOpenLocalBook: (book: LocalBookRecord) => void;
}

const NLC_QUICK_KEYWORDS = ['史记', '红楼梦', '论语', '资治通鉴'];

function toNlcError(err: unknown, query = ''): NlcDetailedError {
  if (err instanceof NlcClientError) {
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
    officialPortals: buildFallbackNlcPortals(query),
    timestamp: new Date().toISOString(),
  };
}

export function NlcSearchWorkspace({
  onSavedToShelf,
  onOpenLocalBook,
}: NlcSearchWorkspaceProps) {
  const [channel, setChannel] = useState<NlcChannelId>('guji');
  const [searchInput, setSearchInput] = useState('史记');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<NlcDetailedError | null>(null);
  const [searchResponse, setSearchResponse] =
    useState<NlcSearchResponse | null>(null);

  const [selectedItem, setSelectedItem] = useState<NlcCatalogItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<NlcDetailedError | null>(null);
  const [detailResponse, setDetailResponse] =
    useState<NlcDetailResponse | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const [saveCategory, setSaveCategory] = useState<string>('古典文学');
  const [savingShelf, setSavingShelf] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [existingLocalBook, setExistingLocalBook] =
    useState<LocalBookRecord | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);

  const activeChannelMeta = getNlcChannelDescriptor(channel);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      detailAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const detail = detailResponse?.book;
    if (!detail) {
      setExistingLocalBook(null);
      setSaveError(null);
      return;
    }
    let active = true;
    const localId = buildNlcLocalBookId(detail);
    void getBook(localId)
      .then((found) => {
        if (active) setExistingLocalBook(found);
      })
      .catch(() => {
        if (active) setExistingLocalBook(null);
      });
    return () => {
      active = false;
    };
  }, [detailResponse?.book]);

  const executeSearch = useCallback(
    async (
      query: string,
      targetChannel: NlcChannelId,
      page = 1,
    ) => {
      const cleanQuery = query.trim();
      if (!cleanQuery) return;

      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setSearchLoading(true);
      setSearchError(null);

      try {
        const res = await searchNlcCatalog(cleanQuery, {
          channel: targetChannel,
          page,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setSearchResponse(res);
      } catch (err) {
        if (controller.signal.aborted) return;
        setSearchResponse(null);
        setSearchError(toNlcError(err, cleanQuery));
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    },
    [],
  );

  const loadItemDetail = useCallback(async (item: NlcCatalogItem) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setSelectedItem(item);
    setDetailLoading(true);
    setDetailError(null);
    setSaveError(null);
    setMobileDetailOpen(true);

    try {
      const res = await fetchNlcBookDetail(
        {
          searchType: item.searchType,
          showType: item.showType,
          indexName: item.indexName,
          fid: item.fid,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDetailResponse(res);
      if (res.book.channel === 'ebooks') {
        setSaveCategory('学术研究');
      } else if (res.book.channel === 'minguo') {
        setSaveCategory('现代文学');
      } else {
        setSaveCategory('古典文学');
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setDetailResponse(null);
      setDetailError(toNlcError(err, item.title));
    } finally {
      if (!controller.signal.aborted) {
        setDetailLoading(false);
      }
    }
  }, []);

  const handleSaveCatalogBook = async (detail: NlcCatalogDetail) => {
    setSavingShelf(true);
    setSaveError(null);
    try {
      const saved = await saveNlcCatalogToShelf(detail, saveCategory);
      setExistingLocalBook(saved);
      onSavedToShelf(saved);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : '保存国家图书馆书目到本地书架失败。',
      );
    } finally {
      setSavingShelf(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSearch(searchInput, channel, 1);
  };

  const handleChannelChange = (nextChannel: NlcChannelId) => {
    setChannel(nextChannel);
    if (searchInput.trim() && searchResponse) {
      void executeSearch(searchInput, nextChannel, 1);
    }
  };

  const portals: NlcOfficialPortal[] =
    searchResponse?.officialPortals ||
    searchError?.officialPortals ||
    buildFallbackNlcPortals(searchInput);

  const activeDetail = detailResponse?.book || null;
  const activeAccessMeta = activeDetail
    ? ACCESS_POLICY_META[activeDetail.accessType]
    : null;

  return (
    <div className="space-y-6">
      {/* Search & Channel Controls */}
      <section
        aria-label="中国国家图书馆公开书目检索"
        className="bg-white border border-[#E6E1D8] rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
              <Landmark className="w-4 h-4 text-[#1E3A5F] shrink-0" aria-hidden="true" />
              <span>中国国家图书馆 · 公开书目与馆藏检索</span>
            </div>
            <p className="text-xs text-[#57534E]">
              通过 Cloudflare Pages Functions 同源代理访问国家图书馆读者云门户（read.nlc.cn）公开书目；仅展示公开书目与馆藏元数据，不绕过登录或版权限制。
            </p>
          </div>
          <span className="text-xs font-mono text-[#78716C] shrink-0">
            read.nlc.cn · 书目与馆藏
          </span>
        </div>

        {/* Resource Library Channel Selector */}
        <div
          role="tablist"
          aria-label="国家图书馆公开资源库"
          className="flex flex-wrap items-center gap-1.5"
        >
          {NLC_CHANNELS_LIST.map((ch) => {
            const isActive = ch.id === channel;
            return (
              <button
                key={ch.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handleChannelChange(ch.id)}
                className={`px-3 min-h-[36px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#1E3A5F] text-white'
                    : 'bg-[#F5F2EB] text-[#44403C] hover:bg-[#EAE5DA] hover:text-[#1C1917]'
                }`}
              >
                {ch.shortLabel}
              </button>
            );
          })}
        </div>

        <p className="text-xs text-[#57534E] leading-relaxed">
          <strong className="font-medium text-[#1C1917]">
            {activeChannelMeta.label}
          </strong>
          <span className="mx-1.5 text-[#D6D0C4]" aria-hidden="true">·</span>
          <span>{activeChannelMeta.description}</span>
          <span className="mx-1.5 text-[#D6D0C4]" aria-hidden="true">·</span>
          <span
            className={`font-medium ${ACCESS_POLICY_META[activeChannelMeta.defaultAccessType].toneClass}`}
          >
            {activeChannelMeta.defaultAccessLabel}
          </span>
        </p>

        <form
          onSubmit={handleFormSubmit}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <label htmlFor="nlc-search-input" className="sr-only">
            输入书名、责任者或主题检索中国国家图书馆公开书目
          </label>
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="nlc-search-input"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="输入书名、作者或关键词（如：史记、红楼梦、论语）"
              maxLength={100}
              className="w-full pl-10 pr-4 min-h-[44px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={searchLoading}
            className="px-6 min-h-[44px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
          >
            {searchLoading ? '检索中…' : '检索国图书目'}
          </button>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[#EFECE6] text-xs text-[#78716C]">
          <div className="flex flex-wrap items-center gap-2">
            <span>常用书目示例：</span>
            {NLC_QUICK_KEYWORDS.map((word) => (
              <button
                key={word}
                type="button"
                onClick={() => {
                  setSearchInput(word);
                  void executeSearch(word, channel, 1);
                }}
                className="px-2.5 py-1 text-xs font-medium text-[#44403C] bg-[#F5F2EB] hover:bg-[#EAE5DA] hover:text-[#1C1917] rounded transition-colors whitespace-nowrap"
              >
                {word}
              </button>
            ))}
          </div>

          {/* Explicit 3-tier access legend (zero-pill unboxed editorial text) */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px]">
            <span className="text-[#15803D]">可合法下载（公开域）</span>
            <span className="text-[#D6D0C4]" aria-hidden="true">·</span>
            <span className="text-[#1E3A5F]">仅限官方在线阅读</span>
            <span className="text-[#D6D0C4]" aria-hidden="true">·</span>
            <span className="text-[#B45309]">需登录/借阅/馆内授权</span>
          </div>
        </div>
      </section>

      {/* Results List + Holdings & Metadata Detail Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Catalog Results */}
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#1C1917]">
              国家图书馆书目结果
            </h2>
            {searchResponse && (
              <span className="text-xs font-mono tabular-nums text-[#78716C]">
                共 {searchResponse.pagination.totalHits.toLocaleString('zh-CN')} 条 ·{' '}
                {searchResponse.clientDurationMs} ms
              </span>
            )}
          </div>

          {searchLoading ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg p-8 flex items-center justify-center gap-2.5 text-sm text-[#57534E]">
              <Loader2 className="w-4 h-4 animate-spin text-[#1E3A5F]" aria-hidden="true" />
              <span>正在通过代理检索国家图书馆公开书目…</span>
            </div>
          ) : searchError ? (
            <div
              role="alert"
              className="bg-white border border-[#E5C5C5] rounded-lg p-5 space-y-3"
            >
              <div className="flex items-start gap-2.5 text-[#991B1B]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1 text-xs sm:text-sm">
                  <p className="font-semibold">{searchError.stageLabel}</p>
                  <p>{searchError.message}</p>
                </div>
              </div>
              <div className="pt-2 border-t border-[#F3E2E2] text-xs font-mono text-[#78716C] flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
                <span>代码：{searchError.code}</span>
                {searchError.httpStatus && (
                  <span>HTTP {searchError.httpStatus}</span>
                )}
                {searchError.upstreamStatus && (
                  <span>上游 {searchError.upstreamStatus}</span>
                )}
                <span>耗时 {searchError.clientDurationMs} ms</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void executeSearch(searchInput, channel, 1)}
                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[36px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>重新检索</span>
                </button>
                <span className="text-xs text-[#78716C]">
                  或直接点击下方官方入口跳转国家图书馆原站查询。
                </span>
              </div>
            </div>
          ) : !searchResponse ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-5 py-10 text-center space-y-2">
              <p className="text-sm font-medium text-[#1C1917]">
                等待检索国家图书馆公开书目
              </p>
              <p className="text-xs text-[#78716C] leading-relaxed">
                选择上方资源库（如「数字古籍」「电子图书」「民国图书」「善本联合书目」），输入关键词后点击「检索国图书目」查看真实书目、馆藏信息与官方详情链接。
              </p>
            </div>
          ) : searchResponse.results.length === 0 ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-5 py-10 text-center space-y-2">
              <p className="text-sm font-medium text-[#1C1917]">
                在「{searchResponse.source.channelLabel}」中未找到「{searchResponse.query}」
              </p>
              <p className="text-xs text-[#78716C]">
                可以切换上方其他资源库（例如「电子图书」或「民国图书」），或通过下方 OPAC 馆藏目录官方入口查询。
              </p>
            </div>
          ) : (
            <div className="bg-white border border-[#E6E1D8] rounded-lg overflow-hidden">
              <ul className="divide-y divide-[#EFECE6]">
                {searchResponse.results.map((item) => {
                  const isSelected = selectedItem?.id === item.id;
                  const policy = ACCESS_POLICY_META[item.accessType];
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => void loadItemDetail(item)}
                        className={`w-full text-left px-4 py-3.5 transition-colors space-y-1.5 ${
                          isSelected ? 'bg-[#F3F6FA]' : 'hover:bg-[#FAF8F4]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <h3
                            className={`font-serif text-sm sm:text-base font-semibold leading-snug break-words ${
                              isSelected ? 'text-[#1E3A5F]' : 'text-[#1C1917]'
                            }`}
                          >
                            {item.title}
                          </h3>
                          <span className="text-[11px] font-medium text-[#1E3A5F] shrink-0 whitespace-nowrap pt-0.5">
                            {isSelected ? '当前查看' : '查看馆藏'}
                          </span>
                        </div>

                        <div className="text-xs text-[#57534E] space-y-0.5">
                          {item.authorDisplay && (
                            <p className="truncate">责任者：{item.authorDisplay}</p>
                          )}
                          {(item.publisher || item.publicationDate) && (
                            <p className="truncate text-[#78716C]">
                              {[item.publisher, item.publicationDate]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#78716C] tabular-nums">
                          <span>{item.channelLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span className={policy.toneClass}>
                            {policy.shortLabel}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{item.fid}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>

              {/* Pagination */}
              {searchResponse.pagination.totalPages > 1 && (
                <div className="px-4 py-3 border-t border-[#EFECE6] bg-[#FCFBF8] flex items-center justify-between gap-2 text-xs tabular-nums">
                  <span className="text-[#78716C]">
                    第 {searchResponse.pagination.page} /{' '}
                    {searchResponse.pagination.totalPages} 页
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!searchResponse.pagination.hasPrev || searchLoading}
                      onClick={() =>
                        void executeSearch(
                          searchResponse.query,
                          searchResponse.source.channel,
                          searchResponse.pagination.page - 1,
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 min-h-[34px] text-xs font-medium rounded border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>上一页</span>
                    </button>
                    <button
                      type="button"
                      disabled={!searchResponse.pagination.hasNext || searchLoading}
                      onClick={() =>
                        void executeSearch(
                          searchResponse.query,
                          searchResponse.source.channel,
                          searchResponse.pagination.page + 1,
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 min-h-[34px] text-xs font-medium rounded border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
                    >
                      <span>下一页</span>
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Detailed Catalog Record, Holdings & Access Policy */}
        <div
          className={`lg:col-span-7 ${
            mobileDetailOpen
              ? 'fixed inset-0 z-30 bg-[#FAF8F4] overflow-y-auto p-4 pb-20 lg:static lg:inset-auto lg:z-auto lg:bg-transparent lg:overflow-visible lg:p-0'
              : 'hidden lg:block'
          }`}
        >
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              {mobileDetailOpen && (
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="lg:hidden inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F]"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  <span>返回列表</span>
                </button>
              )}
              <h2 className="text-sm font-semibold text-[#1C1917]">
                详细书目、馆藏信息与访问权限
              </h2>
            </div>
            {selectedItem && (
              <span className="text-xs font-mono text-[#78716C] truncate max-w-[50%]">
                {selectedItem.indexName} / {selectedItem.fid}
              </span>
            )}
          </div>

          {!selectedItem ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-14 text-center space-y-2">
              <p className="font-serif text-base font-medium text-[#1C1917]">
                选择左侧书目查看国家图书馆完整著录与馆藏信息
              </p>
              <p className="text-xs text-[#78716C] max-w-md mx-auto leading-relaxed">
                将实时抓取该条目的出版社、出版日期、ISBN、馆藏索书号/善本书号、版本说明、卷册列表，并自动识别官方访问权限（在线阅览或需馆内/登录授权）。
              </p>
            </div>
          ) : detailLoading ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg p-10 flex items-center justify-center gap-2.5 text-sm text-[#57534E]">
              <Loader2 className="w-4 h-4 animate-spin text-[#1E3A5F]" aria-hidden="true" />
              <span>正在获取《{selectedItem.title}》的国家图书馆详情页…</span>
            </div>
          ) : detailError ? (
            <div
              role="alert"
              className="bg-white border border-[#E5C5C5] rounded-lg p-6 space-y-4"
            >
              <div className="flex items-start gap-2.5 text-[#991B1B]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1 text-sm">
                  <p className="font-semibold">{detailError.stageLabel}</p>
                  <p className="text-xs sm:text-sm">{detailError.message}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadItemDetail(selectedItem)}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>重试加载详情</span>
                </button>
                {isSafeNlcUrl(selectedItem.detailUrl) && (
                  <a
                    href={selectedItem.detailUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 min-h-[38px] text-xs font-medium text-[#1E3A5F] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] rounded-md whitespace-nowrap"
                  >
                    <span>直接访问国家图书馆原页</span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>
          ) : activeDetail ? (
            <article className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-5">
              {/* Header: Title + Author + Access Level */}
              <header className="space-y-2 pb-4 border-b border-[#EFECE6]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#78716C]">
                  <span>
                    中国国家图书馆 · {activeDetail.channelLabel}
                  </span>
                  {activeAccessMeta && (
                    <span className={`font-medium ${activeAccessMeta.toneClass}`}>
                      {activeAccessMeta.label}（{activeDetail.accessLabel}）
                    </span>
                  )}
                </div>

                <h3 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug break-words">
                  {activeDetail.title}
                </h3>

                {activeDetail.pinyinTitle && (
                  <p className="text-xs font-mono text-[#78716C]">
                    {activeDetail.pinyinTitle}
                  </p>
                )}

                <p className="text-sm text-[#44403C]">
                  作者 / 责任者：
                  <strong className="font-medium text-[#1C1917]">
                    {activeDetail.authorDisplay || '未著录'}
                  </strong>
                </p>
              </header>

              {/* Access Policy Explanation (Transparent & Compliant) */}
              <div className="bg-[#FAF8F4] border border-[#E6E1D8] rounded-md px-4 py-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#1C1917]">
                    资源访问权限说明
                  </span>
                  {activeAccessMeta && (
                    <span className={`font-medium ${activeAccessMeta.toneClass}`}>
                      {activeAccessMeta.shortLabel}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#57534E] leading-relaxed">
                  {activeDetail.accessNote}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {activeDetail.onlineReadUrl &&
                    isSafeNlcUrl(activeDetail.onlineReadUrl) && (
                      <a
                        href={activeDetail.onlineReadUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
                      >
                        <span>前往国家图书馆官方在线阅览</span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    )}
                  {isSafeNlcUrl(activeDetail.detailUrl) && (
                    <a
                      href={activeDetail.detailUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                    >
                      <span>打开国图资源详情页</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>

              {/* Structured Core Bibliographic & Holdings Metadata */}
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-xs sm:text-sm tabular-nums">
                <div className="space-y-0.5">
                  <dt className="text-xs text-[#78716C]">出版社 / 出版者</dt>
                  <dd className="text-[#1C1917]">
                    {activeDetail.publisher || '未著录'}
                    {activeDetail.publicationPlace
                      ? `（${activeDetail.publicationPlace}）`
                      : ''}
                  </dd>
                </div>

                <div className="space-y-0.5">
                  <dt className="text-xs text-[#78716C]">出版时间 / 发行项</dt>
                  <dd className="text-[#1C1917] font-mono">
                    {activeDetail.publicationDate || '未著录'}
                  </dd>
                </div>

                <div className="space-y-0.5">
                  <dt className="text-xs text-[#78716C]">ISBN</dt>
                  <dd className="text-[#1C1917] font-mono">
                    {activeDetail.isbn || '未著录'}
                  </dd>
                </div>

                <div className="space-y-0.5">
                  <dt className="text-xs text-[#78716C]">分类号（中图 / 四部）</dt>
                  <dd className="text-[#1C1917] font-mono">
                    {activeDetail.classification || '未著录'}
                  </dd>
                </div>

                <div className="sm:col-span-2 space-y-0.5 pt-2 border-t border-[#EFECE6]">
                  <dt className="text-xs text-[#78716C]">馆藏信息 / 索书号 / 善本书号</dt>
                  <dd className="text-[#1C1917] leading-relaxed break-words">
                    {activeDetail.holdings || activeDetail.callNumber || '当前页面未列出馆藏索书号，请通过 OPAC 馆藏目录核查。'}
                  </dd>
                </div>

                {activeDetail.edition && (
                  <div className="sm:col-span-2 space-y-0.5">
                    <dt className="text-xs text-[#78716C]">版本与书目史注</dt>
                    <dd className="text-[#44403C] leading-relaxed">
                      {activeDetail.edition}
                    </dd>
                  </div>
                )}

                {activeDetail.series && (
                  <div className="space-y-0.5">
                    <dt className="text-xs text-[#78716C]">丛编项</dt>
                    <dd className="text-[#44403C]">{activeDetail.series}</dd>
                  </div>
                )}

                {activeDetail.physicalDescription && (
                  <div className="space-y-0.5">
                    <dt className="text-xs text-[#78716C]">载体形态 / 装帧</dt>
                    <dd className="text-[#44403C]">
                      {activeDetail.physicalDescription}
                    </dd>
                  </div>
                )}

                {activeDetail.subjects.length > 0 && (
                  <div className="sm:col-span-2 space-y-0.5">
                    <dt className="text-xs text-[#78716C]">主题词</dt>
                    <dd className="text-[#44403C]">
                      {activeDetail.subjects.join(' · ')}
                    </dd>
                  </div>
                )}
              </dl>

              {activeDetail.summary && (
                <div className="pt-3 border-t border-[#EFECE6] space-y-1">
                  <h4 className="text-xs font-medium text-[#78716C]">内容摘要</h4>
                  <p className="text-xs sm:text-sm text-[#44403C] leading-relaxed">
                    {activeDetail.summary}
                  </p>
                </div>
              )}

              {/* Volumes list for multi-volume digitized ancient / Republican books */}
              {activeDetail.volumes.length > 0 && (
                <div className="pt-3 border-t border-[#EFECE6] space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <h4 className="font-medium text-[#78716C]">
                      官方卷册列表（展示前 {activeDetail.volumes.length} 册）
                    </h4>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {activeDetail.volumes.map((vol, idx) =>
                      vol.readUrl && isSafeNlcUrl(vol.readUrl) ? (
                        <a
                          key={`${vol.label}-${idx}`}
                          href={vol.readUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-[#1E3A5F] bg-[#FAF8F4] border border-[#E6E1D8] hover:border-[#1E3A5F] rounded transition-colors whitespace-nowrap"
                        >
                          <span>{vol.label}</span>
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      ) : (
                        <span
                          key={`${vol.label}-${idx}`}
                          className="px-2.5 py-1.5 text-xs text-[#78716C] bg-[#FAF8F4] border border-[#EFECE6] rounded whitespace-nowrap"
                        >
                          {vol.label}
                        </span>
                      ),
                    )}
                  </div>
                </div>
              )}

              {/* Save Catalog Entry to Local IndexedDB Bookshelf */}
              <div className="pt-4 border-t border-[#EFECE6] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <h4 className="text-xs font-semibold text-[#1C1917]">
                      收藏书目到个人本地书架（IndexedDB）
                    </h4>
                    <p className="text-xs text-[#78716C]">
                      仅保存书名、作者、出版社、ISBN、馆藏与官方详情链接；不下载受限全文。
                    </p>
                  </div>

                  {existingLocalBook ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#15803D]">
                        <BookmarkCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>已收藏于书架</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenLocalBook(existingLocalBook)}
                        className="px-3.5 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md whitespace-nowrap"
                      >
                        在书架中查看
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <label htmlFor="nlc-save-category" className="sr-only">
                        选择书架分类
                      </label>
                      <select
                        id="nlc-save-category"
                        value={saveCategory}
                        onChange={(e) => setSaveCategory(e.target.value)}
                        className="px-2.5 min-h-[38px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                      >
                        {DEFAULT_BOOK_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={savingShelf}
                        onClick={() => void handleSaveCatalogBook(activeDetail)}
                        className="inline-flex items-center gap-1.5 px-4 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                      >
                        <BookMarked className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{savingShelf ? '保存中…' : '收藏书目到书架'}</span>
                      </button>
                    </div>
                  )}
                </div>

                {saveError && (
                  <p role="alert" className="text-xs text-[#991B1B]">
                    {saveError}
                  </p>
                )}
              </div>

              {detailResponse && (
                <footer className="pt-2 border-t border-[#EFECE6] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#78716C] tabular-nums">
                  <span>
                    运行时：{detailResponse.meta.runtime} · 上游耗时{' '}
                    {detailResponse.meta.upstreamDurationMs} ms
                  </span>
                  <span>
                    {(detailResponse.meta.responseBytes / 1024).toFixed(1)} KB
                  </span>
                </footer>
              )}
            </article>
          ) : null}
        </div>
      </div>

      {/* Official NLC Reader SSO Login & Security Boundary Panel */}
      <section
        aria-label="国家图书馆读者官方登录与权限边界"
        className="bg-white border border-[#E6E1D8] rounded-lg p-5 space-y-3.5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
              <KeyRound className="w-4 h-4 text-[#1E3A5F] shrink-0" aria-hidden="true" />
              <span>国家图书馆读者登录与访问权限边界说明</span>
            </div>
            <p className="text-xs text-[#57534E] leading-relaxed max-w-3xl">
              中国国家图书馆未向第三方应用开放 OAuth 授权接口；为保障您的读者证号、身份证号与密码安全，本站不提供代登录或代理转发国图凭证的接口。请直接在国图官方认证域名（<span className="font-mono">sso1.nlc.cn</span>）完成登录后，在浏览器官方会话中访问对应读者资源。
            </p>
          </div>
          <span className="text-xs font-mono text-[#78716C] shrink-0">
            零凭据经手 · 仅官方直连
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-[#EFECE6] text-xs leading-relaxed">
          <div className="space-y-1">
            <p className="font-semibold text-[#1E3A5F]">1. 免登录公开在线阅览</p>
            <p className="text-[#57534E]">
              中华古籍资源库（数字古籍）、部分民国图书与善本联合书目书影，无需登录即可直接通过上方官方链接在线阅览。
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-semibold text-[#15803D]">2. 实名读者远程登录可用</p>
            <p className="text-[#57534E]">
              读者云门户个人中心、部分远程开放外购数据库与 OPAC 借阅查询，需先在下方国图官方统一身份认证页登录读者账号。
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-semibold text-[#B45309]">3. 仅限馆内用机受版权保护内容</p>
            <p className="text-[#57534E]">
              中文电子图书中受版权保护的书目由国图服务端按馆内网络 IP 校验（即使远程登录读者账号也无法在馆外读取全文）。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#EFECE6]">
          {[
            {
              label: '前往读者云门户官方登录',
              url: 'https://sso1.nlc.cn/sso/jsp/mylib-login.jsp?appId=90037&paramUrl=http://read.nlc.cn/user/index',
              primary: true,
            },
            {
              label: '国家图书馆统一身份认证',
              url: 'https://sso1.nlc.cn/sso/login',
              primary: false,
            },
            {
              label: '读者远程数字资源列表',
              url: 'http://read.nlc.cn/outRes/outResList?type=%E5%85%A8%E9%83%A8',
              primary: false,
            },
            {
              label: '新读者实名注册',
              url: 'https://sso1.nlc.cn/sso/userRegist/toRegisteUser',
              primary: false,
            },
          ]
            .filter((link) => isSafeNlcUrl(link.url))
            .map((link) => (
              <a
                key={link.label}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                className={`inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  link.primary
                    ? 'text-white bg-[#1E3A5F] hover:bg-[#162C49]'
                    : 'text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F]'
                }`}
              >
                <span>{link.label}</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            ))}
        </div>
      </section>

      {/* Official NLC Direct Portal Links (Always Available Fallback & OPAC Access) */}
      <section
        aria-label="国家图书馆官方直达入口"
        className="bg-white border border-[#E6E1D8] rounded-lg p-5 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#1C1917]">
            中国国家图书馆官方直达检索入口
          </h3>
          <span className="text-xs text-[#78716C]">
            OPAC 与文津搜索跨境代理偶发超时，可随时直接跳转官网原站检索
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 pt-1">
          {portals
            .filter((p) => isSafeNlcUrl(p.url))
            .map((portal) => {
              const policy = ACCESS_POLICY_META[portal.accessType];
              return (
                <a
                  key={portal.id}
                  href={portal.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group block py-2.5 border-t border-[#EFECE6] space-y-1 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs sm:text-sm font-medium text-[#1C1917] group-hover:text-[#1E3A5F] transition-colors">
                      {portal.name}
                    </span>
                    <ExternalLink
                      className="w-3.5 h-3.5 text-[#78716C] group-hover:text-[#1E3A5F] shrink-0"
                      aria-hidden="true"
                    />
                  </div>
                  <p className="text-xs text-[#78716C] leading-relaxed">
                    <span className={`font-medium ${policy.toneClass}`}>
                      {policy.shortLabel}
                    </span>
                    <span className="mx-1.5 text-[#D6D0C4]" aria-hidden="true">·</span>
                    <span>{portal.note}</span>
                  </p>
                </a>
              );
            })}
        </div>
      </section>
    </div>
  );
}
