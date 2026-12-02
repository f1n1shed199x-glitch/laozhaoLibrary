import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookMarked,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  DEFAULT_BOOK_CATEGORIES,
  type LocalBookRecord,
} from '../library/types';
import {
  fetchOpenLibraryWork,
  isSafeOpenLibraryUrl,
  OpenLibraryClientError,
  searchOpenLibrary,
} from '../services/openLibraryClient';
import { ACCESS_POLICY_META } from '../sources/nlcProvider';
import {
  buildOpenLibraryLocalBookId,
  saveOpenLibraryToShelf,
  ZLIB_COMPLIANCE_ASSESSMENT,
} from '../sources/openLibraryProvider';
import { getBook } from '../storage/libraryDb';
import type {
  OpenLibraryDetailedError,
  OpenLibraryLangFilter,
  OpenLibrarySearchItem,
  OpenLibrarySearchMode,
  OpenLibrarySearchResponse,
  OpenLibraryWorkDetail,
} from '../types/openLibrary';

interface OpenCatalogWorkspaceProps {
  onSavedToShelf: (book: LocalBookRecord) => void;
  onOpenLocalBook: (book: LocalBookRecord) => void;
}

const MODE_OPTIONS: Array<{
  id: OpenLibrarySearchMode;
  label: string;
  placeholder: string;
}> = [
  {
    id: 'keyword',
    label: '书名 / 综合',
    placeholder: '输入中英文书名或关键词（如：三体、红楼梦、Pride and Prejudice）',
  },
  {
    id: 'isbn',
    label: 'ISBN 精确检索',
    placeholder: '输入 10 位或 13 位 ISBN（如：9787532516117、9780765382030）',
  },
  {
    id: 'author',
    label: '作者检索',
    placeholder: '输入中英文作者名（如：刘慈欣、鲁迅、Jane Austen）',
  },
];

const QUICK_TESTS: Array<{
  label: string;
  query: string;
  mode: OpenLibrarySearchMode;
}> = [
  { label: 'Three Body Problem', query: 'Three Body Problem', mode: 'keyword' },
  { label: '红楼梦', query: '红楼梦', mode: 'keyword' },
  { label: 'ISBN 9787532516117', query: '9787532516117', mode: 'isbn' },
  { label: 'Pride and Prejudice（公开域）', query: 'Pride and Prejudice', mode: 'keyword' },
];

function toOlError(err: unknown): OpenLibraryDetailedError {
  if (err instanceof OpenLibraryClientError) {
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

export function OpenCatalogWorkspace({
  onSavedToShelf,
  onOpenLocalBook,
}: OpenCatalogWorkspaceProps) {
  const [mode, setMode] = useState<OpenLibrarySearchMode>('keyword');
  const [lang, setLang] = useState<OpenLibraryLangFilter>('all');
  const [searchInput, setSearchInput] = useState('Three Body Problem');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] =
    useState<OpenLibraryDetailedError | null>(null);
  const [searchResponse, setSearchResponse] =
    useState<OpenLibrarySearchResponse | null>(null);

  const [selectedItem, setSelectedItem] =
    useState<OpenLibrarySearchItem | null>(null);
  const [workLoading, setWorkLoading] = useState(false);
  const [workDetail, setWorkDetail] = useState<OpenLibraryWorkDetail | null>(
    null,
  );
  const [workNotice, setWorkNotice] = useState<string | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const [saveCategory, setSaveCategory] = useState<string>('学术研究');
  const [savingShelf, setSavingShelf] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [existingLocalBook, setExistingLocalBook] =
    useState<LocalBookRecord | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const workAbortRef = useRef<AbortController | null>(null);

  const activeModeMeta =
    MODE_OPTIONS.find((m) => m.id === mode) || MODE_OPTIONS[0];

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      workAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!selectedItem) {
      setExistingLocalBook(null);
      setSaveError(null);
      return;
    }
    let active = true;
    void getBook(buildOpenLibraryLocalBookId(selectedItem.workId))
      .then((found) => {
        if (active) setExistingLocalBook(found);
      })
      .catch(() => {
        if (active) setExistingLocalBook(null);
      });
    return () => {
      active = false;
    };
  }, [selectedItem]);

  const executeSearch = useCallback(
    async (
      query: string,
      targetMode: OpenLibrarySearchMode,
      targetLang: OpenLibraryLangFilter,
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
        const res = await searchOpenLibrary(cleanQuery, {
          mode: targetMode,
          lang: targetLang,
          page,
          limit: 12,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setSearchResponse(res);
      } catch (err) {
        if (controller.signal.aborted) return;
        setSearchResponse(null);
        setSearchError(toOlError(err));
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    },
    [],
  );

  const selectItemAndLoadWork = useCallback(
    async (item: OpenLibrarySearchItem) => {
      workAbortRef.current?.abort();
      const controller = new AbortController();
      workAbortRef.current = controller;

      setSelectedItem(item);
      setWorkDetail(null);
      setWorkNotice(null);
      setSaveError(null);
      setWorkLoading(true);
      setMobileDetailOpen(true);

      try {
        const res = await fetchOpenLibraryWork(item.workId, controller.signal);
        if (controller.signal.aborted) return;
        setWorkDetail(res.work);
      } catch (err) {
        if (controller.signal.aborted) return;
        setWorkNotice(
          `作品详细简介获取降级（${
            err instanceof Error ? err.message : '网络异常'
          }），当前展示检索返回的完整出版与 ISBN 信息。`,
        );
      } finally {
        if (!controller.signal.aborted) {
          setWorkLoading(false);
        }
      }
    },
    [],
  );

  const handleSaveCatalog = async () => {
    if (!selectedItem) return;
    setSavingShelf(true);
    setSaveError(null);
    try {
      const saved = await saveOpenLibraryToShelf(
        selectedItem,
        workDetail,
        saveCategory,
      );
      setExistingLocalBook(saved);
      onSavedToShelf(saved);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : '保存国际书目到本地书架失败。',
      );
    } finally {
      setSavingShelf(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSearch(searchInput, mode, lang, 1);
  };

  return (
    <div className="space-y-6">
      {/* Stage E: Z-Library Compliance & Legal Alternative Disclosure */}
      <section
        aria-label="阶段 E：Z-Library 合规评估与替代接入说明"
        className="bg-white border border-[#E6E1D8] rounded-lg p-5 space-y-3.5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
              <ShieldCheck
                className="w-4 h-4 text-[#1E3A5F] shrink-0"
                aria-hidden="true"
              />
              <span>阶段 E 评估结论：Z-Library 合规边界与国际开放书目替代方案</span>
            </div>
            <p className="text-xs text-[#57534E]">
              结论：<strong className="font-medium text-[#1C1917]">{ZLIB_COMPLIANCE_ASSESSMENT.decision}</strong>
            </p>
          </div>
          <span className="text-xs font-mono text-[#78716C] shrink-0">
            openlibrary.org · 官方公开 JSON API
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-[#EFECE6] text-xs leading-relaxed">
          {ZLIB_COMPLIANCE_ASSESSMENT.reasons.map((item) => (
            <div key={item.title} className="space-y-1">
              <p className="font-semibold text-[#1C1917]">{item.title}</p>
              <p className="text-[#57534E]">{item.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Open Library International Catalog & ISBN Search Controls */}
      <section
        aria-label="Open Library 国际开放书目检索"
        className="bg-white border border-[#E6E1D8] rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
            <Globe className="w-4 h-4 text-[#1E3A5F] shrink-0" aria-hidden="true" />
            <span>Open Library 国际开放书目与 ISBN 检索</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="检索维度"
              className="inline-flex items-center gap-1"
            >
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === opt.id}
                  onClick={() => setMode(opt.id)}
                  className={`px-2.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    mode === opt.id
                      ? 'bg-[#1E3A5F] text-white'
                      : 'bg-[#F5F2EB] text-[#44403C] hover:bg-[#EAE5DA]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <label htmlFor="ol-lang-filter" className="sr-only">
              语言筛选
            </label>
            <select
              id="ol-lang-filter"
              value={lang}
              onChange={(e) => {
                const nextLang = e.target.value as OpenLibraryLangFilter;
                setLang(nextLang);
                if (searchInput.trim() && searchResponse) {
                  void executeSearch(searchInput, mode, nextLang, 1);
                }
              }}
              className="px-2.5 min-h-[34px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
            >
              <option value="all">全部语言</option>
              <option value="chi">中文（chi）</option>
              <option value="eng">英文（eng）</option>
            </select>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <label htmlFor="ol-search-input" className="sr-only">
            输入书名、作者或 ISBN 检索 Open Library
          </label>
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="ol-search-input"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={activeModeMeta.placeholder}
              maxLength={120}
              className="w-full pl-10 pr-4 min-h-[44px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={searchLoading}
            className="px-6 min-h-[44px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {searchLoading ? '检索中…' : '检索国际书目'}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C]">
          <span>快速验证示例：</span>
          {QUICK_TESTS.map((sample) => (
            <button
              key={sample.label}
              type="button"
              onClick={() => {
                setMode(sample.mode);
                setSearchInput(sample.query);
                void executeSearch(sample.query, sample.mode, lang, 1);
              }}
              className="px-2.5 py-1 text-xs font-medium text-[#44403C] bg-[#F5F2EB] hover:bg-[#EAE5DA] hover:text-[#1C1917] rounded transition-colors whitespace-nowrap"
            >
              {sample.label}
            </button>
          ))}
        </div>
      </section>

      {/* Results Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Results List */}
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#1C1917]">
              国际书目检索结果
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
              <Loader2
                className="w-4 h-4 animate-spin text-[#1E3A5F]"
                aria-hidden="true"
              />
              <span>正在通过代理检索 Open Library 开放书目…</span>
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
              <button
                type="button"
                onClick={() => void executeSearch(searchInput, mode, lang, 1)}
                className="inline-flex items-center gap-1.5 px-3.5 min-h-[36px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>重新检索</span>
              </button>
            </div>
          ) : !searchResponse ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-5 py-10 text-center space-y-2">
              <p className="text-sm font-medium text-[#1C1917]">
                等待检索 Open Library 国际开放书目
              </p>
              <p className="text-xs text-[#78716C] leading-relaxed">
                支持按书名、作者或 10/13 位 ISBN 检索全球出版元数据，并将书目收藏到本地书架，便于后续关联个人合法 EPUB / PDF / TXT 文件。
              </p>
            </div>
          ) : searchResponse.results.length === 0 ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-5 py-10 text-center space-y-2">
              <p className="text-sm font-medium text-[#1C1917]">
                未找到与「{searchResponse.query}」匹配的书目
              </p>
              <p className="text-xs text-[#78716C]">
                可尝试切换「书名 / ISBN / 作者」检索维度，或将语言筛选设为「全部语言」。
              </p>
            </div>
          ) : (
            <div className="bg-white border border-[#E6E1D8] rounded-lg overflow-hidden">
              <ul className="divide-y divide-[#EFECE6]">
                {searchResponse.results.map((item) => {
                  const isSelected = selectedItem?.workId === item.workId;
                  const policy = ACCESS_POLICY_META[item.accessType];
                  return (
                    <li key={item.workId}>
                      <button
                        type="button"
                        onClick={() => void selectItemAndLoadWork(item)}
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
                            {isSelected ? '当前查看' : '查看书目'}
                          </span>
                        </div>

                        <div className="text-xs text-[#57534E] space-y-0.5">
                          {item.authorDisplay && (
                            <p className="truncate">作者：{item.authorDisplay}</p>
                          )}
                          <p className="truncate text-[#78716C] tabular-nums">
                            {[
                              item.publisherDisplay,
                              item.firstPublishYear,
                              item.primaryIsbn ? `ISBN ${item.primaryIsbn}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || '出版信息待展开查看'}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#78716C] tabular-nums">
                          <span className={policy.toneClass}>
                            {item.accessLabel}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{item.editionCount} 个版本</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{item.workId}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>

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
                          searchResponse.source.mode,
                          searchResponse.source.lang,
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
                          searchResponse.source.mode,
                          searchResponse.source.lang,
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

        {/* Right: Detailed Metadata, ISBNs & Access Policy */}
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
                国际书目详情、ISBN 与访问权限
              </h2>
            </div>
            {selectedItem && (
              <span className="text-xs font-mono text-[#78716C]">
                {selectedItem.workId}
              </span>
            )}
          </div>

          {!selectedItem ? (
            <div className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-14 text-center space-y-2">
              <p className="font-serif text-base font-medium text-[#1C1917]">
                选择左侧书目查看完整 ISBN、出版信息与开放获取状态
              </p>
              <p className="text-xs text-[#78716C] max-w-md mx-auto leading-relaxed">
                系统将自动区分公开域开放获取、受控数字借阅以及仅书目元数据三类权限，支持一键收藏书目到本地书架。
              </p>
            </div>
          ) : (
            <article className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-5">
              <header className="space-y-2 pb-4 border-b border-[#EFECE6]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#78716C]">
                  <span>Open Library · Internet Archive 国际书目</span>
                  <span
                    className={`font-medium ${ACCESS_POLICY_META[selectedItem.accessType].toneClass}`}
                  >
                    {ACCESS_POLICY_META[selectedItem.accessType].label}（
                    {selectedItem.accessLabel}）
                  </span>
                </div>

                <h3 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug break-words">
                  {selectedItem.title}
                </h3>
                {selectedItem.subtitle && (
                  <p className="text-sm text-[#57534E]">
                    {selectedItem.subtitle}
                  </p>
                )}
                <p className="text-sm text-[#44403C]">
                  作者：
                  <strong className="font-medium text-[#1C1917]">
                    {selectedItem.authorDisplay || '未著录'}
                  </strong>
                </p>
              </header>

              {/* Access Policy Box */}
              <div className="bg-[#FAF8F4] border border-[#E6E1D8] rounded-md px-4 py-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#1C1917]">
                    合规访问与获取说明
                  </span>
                  <span
                    className={`font-medium ${ACCESS_POLICY_META[selectedItem.accessType].toneClass}`}
                  >
                    {selectedItem.accessLabel}
                  </span>
                </div>
                <p className="text-xs text-[#57534E] leading-relaxed">
                  {selectedItem.accessNote}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {selectedItem.onlineReadUrl &&
                    isSafeOpenLibraryUrl(selectedItem.onlineReadUrl) && (
                      <a
                        href={selectedItem.onlineReadUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md whitespace-nowrap"
                      >
                        <span>
                          {selectedItem.accessType === 'public_downloadable'
                            ? '前往官方开放阅读 / 下载'
                            : '前往 Open Library 官网借阅'}
                        </span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    )}
                  {isSafeOpenLibraryUrl(selectedItem.detailUrl) && (
                    <a
                      href={selectedItem.detailUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md whitespace-nowrap"
                    >
                      <span>打开 Open Library 书目页</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>

              {/* Bibliographic Metadata */}
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-xs sm:text-sm tabular-nums">
                <div className="space-y-0.5">
                  <dt className="text-xs text-[#78716C]">首版年份 / 出版日期</dt>
                  <dd className="font-mono text-[#1C1917]">
                    {workDetail?.firstPublishDate ||
                      selectedItem.firstPublishYear ||
                      '未著录'}
                  </dd>
                </div>

                <div className="space-y-0.5">
                  <dt className="text-xs text-[#78716C]">版本与语言</dt>
                  <dd className="text-[#1C1917]">
                    收录 {selectedItem.editionCount} 个版本
                    {selectedItem.languages.length > 0
                      ? ` · ${selectedItem.languages.join(', ')}`
                      : ''}
                  </dd>
                </div>

                <div className="sm:col-span-2 space-y-0.5">
                  <dt className="text-xs text-[#78716C]">出版社</dt>
                  <dd className="text-[#1C1917] break-words">
                    {selectedItem.publishers.length > 0
                      ? selectedItem.publishers.join(' / ')
                      : '未著录'}
                  </dd>
                </div>

                <div className="sm:col-span-2 space-y-0.5">
                  <dt className="text-xs text-[#78716C]">ISBN（ISBN-13 / ISBN-10）</dt>
                  <dd className="font-mono text-[#1C1917] break-all">
                    {selectedItem.isbns.length > 0
                      ? selectedItem.isbns.join(' · ')
                      : '未著录'}
                  </dd>
                </div>

                {(workDetail?.subjects.length || selectedItem.subjects.length) >
                  0 && (
                  <div className="sm:col-span-2 space-y-0.5 pt-2 border-t border-[#EFECE6]">
                    <dt className="text-xs text-[#78716C]">主题分类</dt>
                    <dd className="text-[#44403C] leading-relaxed">
                      {(workDetail?.subjects.length
                        ? workDetail.subjects
                        : selectedItem.subjects
                      )
                        .slice(0, 10)
                        .join(' · ')}
                    </dd>
                  </div>
                )}
              </dl>

              {/* Work Description */}
              <div className="pt-3 border-t border-[#EFECE6] space-y-1.5">
                <h4 className="text-xs font-medium text-[#78716C]">作品简介</h4>
                {workLoading ? (
                  <p className="inline-flex items-center gap-1.5 text-xs text-[#78716C]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    <span>正在加载 Open Library 作品详情…</span>
                  </p>
                ) : workDetail?.description ? (
                  <p className="text-xs sm:text-sm text-[#44403C] leading-relaxed whitespace-pre-line">
                    {workDetail.description}
                  </p>
                ) : (
                  <p className="text-xs text-[#78716C]">
                    {workNotice || '该作品在 Open Library 中未提供扩展简介文本。'}
                  </p>
                )}
              </div>

              {/* Save to Local Bookshelf */}
              <div className="pt-4 border-t border-[#EFECE6] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <h4 className="text-xs font-semibold text-[#1C1917]">
                      收藏书目到个人本地书架（IndexedDB）
                    </h4>
                    <p className="text-xs text-[#78716C]">
                      保存书名、作者、ISBN、出版社与官方链接；便于统一管理并关联您合法取得的本地电子书。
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
                      <label htmlFor="ol-save-category" className="sr-only">
                        选择书架分类
                      </label>
                      <select
                        id="ol-save-category"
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
                        onClick={() => void handleSaveCatalog()}
                        className="inline-flex items-center gap-1.5 px-4 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md whitespace-nowrap"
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
            </article>
          )}
        </div>
      </div>
    </div>
  );
}
