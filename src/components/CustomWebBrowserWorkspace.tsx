import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  BookMarked,
  Check,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_BOOK_CATEGORIES,
  type LocalBookRecord,
  type LocalChapterRecord,
} from '../library/types';
import {
  buildSearchUrlFromForm,
  buildSearchUrlFromTemplate,
  fetchWebBrowsePage,
  WebBrowseClientError,
} from '../services/webBrowserClient';
import {
  addCustomSite,
  deleteCustomSite,
  extractDomainLabel,
  isValidHttpUrl,
  loadCustomSites,
  normalizeUserWebUrl,
  touchCustomSiteVisited,
  updateCustomSite,
} from '../storage/customSitesStore';
import {
  generateLocalBookId,
  getBookChaptersMeta,
  makeChapterRecordId,
  saveBookPackage,
  upsertBookChapters,
} from '../storage/libraryDb';
import type {
  BrowserViewMode,
  CustomWebSite,
  WebBrowsePageData,
} from '../types/webBrowser';

interface CustomWebBrowserWorkspaceProps {
  existingBooks: LocalBookRecord[];
  onSavedToShelf: (book: LocalBookRecord) => void;
  onOpenLocalBook: (book: LocalBookRecord) => void;
  externalUrlRequest?: { url: string; nonce: number } | null;
}

export function CustomWebBrowserWorkspace({
  existingBooks,
  onSavedToShelf,
  onOpenLocalBook,
  externalUrlRequest,
}: CustomWebBrowserWorkspaceProps) {
  const [sites, setSites] = useState<CustomWebSite[]>(() => loadCustomSites());
  const [activeSiteId, setActiveSiteId] = useState<string | null>(null);

  // Browser navigation state
  const [urlInput, setUrlInput] = useState('');
  const [urlInputError, setUrlInputError] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [viewMode, setViewMode] = useState<BrowserViewMode>('iframe');
  const [iframeReloadKey, setIframeReloadKey] = useState(0);
  const [iframeLoaded, setIframeLoaded] = useState(false);

  // In-site search input (uses custom site search template OR detected HTML <form>)
  const [siteSearchKeyword, setSiteSearchKeyword] = useState('');
  const [linkFilterKeyword, setLinkFilterKeyword] = useState('');

  // Optional background/reader page inspection (/api/web/browse)
  const [inspectLoading, setInspectLoading] = useState(false);
  const [pageData, setPageData] = useState<WebBrowsePageData | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  // Add / Edit Custom Website panel
  const [siteFormOpen, setSiteFormOpen] = useState(false);
  const [editingSiteId, setEditingSiteId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formSearchTemplate, setFormSearchTemplate] = useState('');
  const [formNote, setFormNote] = useState('');
  const [formPreferredMode, setFormPreferredMode] =
    useState<BrowserViewMode>('iframe');
  const [siteFormError, setSiteFormError] = useState<string | null>(null);

  // Optional Save-to-Bookshelf panel (always optional enhancement)
  const [saveDrawerOpen, setSaveDrawerOpen] = useState(false);
  const [saveMode, setSaveMode] = useState<'new' | 'append'>('new');
  const [appendTargetBookId, setAppendTargetBookId] = useState<string>('');
  const [saveTitle, setSaveTitle] = useState('');
  const [saveAuthor, setSaveAuthor] = useState('');
  const [saveCategory, setSaveCategory] = useState<string>('未分类');
  const [savingToShelf, setSavingToShelf] = useState(false);
  const [saveStatusMessage, setSaveStatusMessage] = useState<string | null>(null);
  const [lastSavedBook, setLastSavedBook] = useState<LocalBookRecord | null>(
    null,
  );

  const inspectAbortRef = useRef<AbortController | null>(null);

  const currentUrl = historyIndex >= 0 ? history[historyIndex] : null;
  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex >= 0 && historyIndex < history.length - 1;

  const activeSite = useMemo(
    () => sites.find((s) => s.id === activeSiteId) || null,
    [activeSiteId, sites],
  );

  const isCurrentSiteSaved = useMemo(() => {
    if (!currentUrl) return false;
    try {
      const host = new URL(currentUrl).hostname.toLowerCase();
      return sites.some((s) => {
        try {
          return new URL(s.url).hostname.toLowerCase() === host;
        } catch {
          return false;
        }
      });
    } catch {
      return false;
    }
  }, [currentUrl, sites]);

  useEffect(() => {
    return () => {
      inspectAbortRef.current?.abort();
    };
  }, []);

  /**
   * Quietly inspect the target URL via /api/web/browse for:
   * - X-Frame-Options / CSP embeddability detection
   * - Native GET search form detection
   * - Universal readable blocks, links & pagination for Reader Mode and optional shelf saving
   * Failure here NEVER prevents direct iframe browsing!
   */
  const inspectUrl = useCallback(async (targetUrl: string) => {
    inspectAbortRef.current?.abort();
    const controller = new AbortController();
    inspectAbortRef.current = controller;

    setInspectLoading(true);
    setInspectError(null);
    setPageData(null);

    try {
      const res = await fetchWebBrowsePage(targetUrl, controller.signal);
      if (controller.signal.aborted) return;
      setPageData(res.page);
    } catch (err) {
      if (controller.signal.aborted) return;
      setPageData(null);
      if (err instanceof WebBrowseClientError) {
        setInspectError(err.info.message);
      } else {
        setInspectError(
          err instanceof Error
            ? err.message
            : '自动解析该网页失败，您仍可直接通过内置原网页或新标签页浏览。',
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        setInspectLoading(false);
      }
    }
  }, []);

  const navigateTo = useCallback(
    (
      rawUrl: string,
      options: {
        mode?: BrowserViewMode;
        siteId?: string | null;
        replaceHistory?: boolean;
      } = {},
    ) => {
      const normalized = normalizeUserWebUrl(rawUrl);
      if (!normalized) {
        setUrlInputError(
          '请输入有效的网页地址（支持直接输入域名，如 example.com 或 https://...）',
        );
        return;
      }

      setUrlInputError(null);
      setUrlInput(normalized);
      setIframeLoaded(false);
      setLinkFilterKeyword('');
      setSaveStatusMessage(null);
      setLastSavedBook(null);

      if (options.mode) {
        setViewMode(options.mode);
      }
      if (options.siteId !== undefined) {
        setActiveSiteId(options.siteId);
      }

      if (options.replaceHistory) {
        setHistory((prev) => {
          if (historyIndex < 0) return [normalized];
          const copy = [...prev];
          copy[historyIndex] = normalized;
          return copy;
        });
      } else {
        setHistory((prev) => {
          const next = prev.slice(0, historyIndex + 1);
          next.push(normalized);
          return next;
        });
        setHistoryIndex((prev) => prev + 1);
      }

      setIframeReloadKey((k) => k + 1);
      void inspectUrl(normalized);
    },
    [historyIndex, inspectUrl],
  );

  const lastExternalNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      externalUrlRequest &&
      externalUrlRequest.url &&
      externalUrlRequest.nonce !== lastExternalNonceRef.current
    ) {
      lastExternalNonceRef.current = externalUrlRequest.nonce;
      navigateTo(externalUrlRequest.url, { siteId: null });
    }
  }, [externalUrlRequest, navigateTo]);

  const handleAddressSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    navigateTo(urlInput, { siteId: null });
  };

  const handleSelectSavedSite = (site: CustomWebSite) => {
    setSites(touchCustomSiteVisited(site.id));
    setSiteSearchKeyword('');
    navigateTo(site.url, {
      mode: site.preferredMode,
      siteId: site.id,
    });
  };

  const handleGoBack = () => {
    if (!canGoBack) return;
    const nextIdx = historyIndex - 1;
    const target = history[nextIdx];
    setHistoryIndex(nextIdx);
    setUrlInput(target);
    setIframeLoaded(false);
    setIframeReloadKey((k) => k + 1);
    void inspectUrl(target);
  };

  const handleGoForward = () => {
    if (!canGoForward) return;
    const nextIdx = historyIndex + 1;
    const target = history[nextIdx];
    setHistoryIndex(nextIdx);
    setUrlInput(target);
    setIframeLoaded(false);
    setIframeReloadKey((k) => k + 1);
    void inspectUrl(target);
  };

  const handleReload = () => {
    if (!currentUrl) return;
    setIframeLoaded(false);
    setIframeReloadKey((k) => k + 1);
    void inspectUrl(currentUrl);
  };

  // Determine the active in-site search mechanism: saved site template OR page's detected GET <form>
  const detectedPrimaryForm =
    pageData && pageData.searchForms.length > 0
      ? pageData.searchForms[0]
      : null;

  const activeSearchTemplate = activeSite?.searchUrlTemplate || null;
  const hasInSiteSearch = Boolean(activeSearchTemplate || detectedPrimaryForm);

  const handleInSiteSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const kw = siteSearchKeyword.trim();
    if (!kw) return;

    let targetSearchUrl: string | null = null;
    if (activeSearchTemplate) {
      targetSearchUrl = buildSearchUrlFromTemplate(activeSearchTemplate, kw);
    } else if (detectedPrimaryForm) {
      targetSearchUrl = buildSearchUrlFromForm(detectedPrimaryForm, kw);
    }

    if (targetSearchUrl) {
      navigateTo(targetSearchUrl);
    }
  };

  // Add / Edit Custom Website handlers
  const openAddSiteForm = (prefillCurrent = false) => {
    setEditingSiteId(null);
    setSiteFormError(null);
    if (prefillCurrent && currentUrl) {
      setFormName(pageData?.title || extractDomainLabel(currentUrl));
      setFormUrl(currentUrl);
      if (detectedPrimaryForm) {
        const sample = buildSearchUrlFromForm(detectedPrimaryForm, 'QUERY_TOKEN');
        setFormSearchTemplate(
          sample ? sample.replace('QUERY_TOKEN', '{query}') : '',
        );
      } else {
        setFormSearchTemplate('');
      }
      setFormNote('');
      setFormPreferredMode(
        pageData && !pageData.canEmbedIframe ? 'reader' : viewMode,
      );
    } else {
      setFormName('');
      setFormUrl('');
      setFormSearchTemplate('');
      setFormNote('');
      setFormPreferredMode('iframe');
    }
    setSiteFormOpen(true);
  };

  const openEditSiteForm = (site: CustomWebSite) => {
    setEditingSiteId(site.id);
    setSiteFormError(null);
    setFormName(site.name);
    setFormUrl(site.url);
    setFormSearchTemplate(site.searchUrlTemplate || '');
    setFormNote(site.note || '');
    setFormPreferredMode(site.preferredMode);
    setSiteFormOpen(true);
  };

  const handleSaveSiteForm = (e: React.FormEvent) => {
    e.preventDefault();
    setSiteFormError(null);
    try {
      if (editingSiteId) {
        const updated = updateCustomSite(editingSiteId, {
          name: formName,
          url: formUrl,
          searchUrlTemplate: formSearchTemplate || null,
          note: formNote || null,
          preferredMode: formPreferredMode,
        });
        setSites(updated);
      } else {
        const updated = addCustomSite({
          name: formName,
          url: formUrl,
          searchUrlTemplate: formSearchTemplate || null,
          note: formNote || null,
          preferredMode: formPreferredMode,
        });
        setSites(updated);
      }
      setSiteFormOpen(false);
      setEditingSiteId(null);
    } catch (err) {
      setSiteFormError(
        err instanceof Error ? err.message : '保存自定义网站失败。',
      );
    }
  };

  const handleDeleteSite = (id: string) => {
    const updated = deleteCustomSite(id);
    setSites(updated);
    if (activeSiteId === id) {
      setActiveSiteId(null);
    }
  };

  // Optional Save-to-Bookshelf panel
  const openSaveDrawer = () => {
    if (!currentUrl) return;
    setSaveTitle(pageData?.title || extractDomainLabel(currentUrl));
    setSaveAuthor(pageData?.author || extractDomainLabel(currentUrl));
    setSaveCategory('未分类');
    setSaveMode('new');
    setAppendTargetBookId(existingBooks[0]?.id || '');
    setSaveStatusMessage(null);
    setLastSavedBook(null);
    setSaveDrawerOpen(true);
  };

  const handleSavePageToShelf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUrl || savingToShelf) return;

    const cleanTitle = saveTitle.trim() || extractDomainLabel(currentUrl);
    const cleanAuthor = saveAuthor.trim() || extractDomainLabel(currentUrl);
    const blocks = pageData?.blocks || [];
    const plainText = blocks.map((b) => b.text).join('\n\n').trim();
    const charCount = plainText.length;
    const nowIso = new Date().toISOString();

    setSavingToShelf(true);
    setSaveStatusMessage(null);

    try {
      if (saveMode === 'append' && appendTargetBookId) {
        const existingChapters = await getBookChaptersMeta(appendTargetBookId);
        const nextOrder =
          existingChapters.length > 0
            ? Math.max(...existingChapters.map((c) => c.order)) + 1
            : 1;
        const chapter: LocalChapterRecord = {
          id: makeChapterRecordId(appendTargetBookId, nextOrder),
          bookId: appendTargetBookId,
          order: nextOrder,
          title: cleanTitle,
          pageTitle: cleanTitle,
          sourceUrl: currentUrl,
          loaded: blocks.length > 0,
          charCount,
          blockCount: blocks.length,
          blocks,
          plainText,
          updatedAt: nowIso,
        };
        const updatedBook = await upsertBookChapters(appendTargetBookId, [
          chapter,
        ]);
        onSavedToShelf(updatedBook);
        setLastSavedBook(updatedBook);
        setSaveStatusMessage(
          `已作为第 ${nextOrder} 章追加到《${updatedBook.title}》`,
        );
      } else {
        const bookId = generateLocalBookId('web');
        const hasReadableContent = blocks.length > 0;
        const chapter: LocalChapterRecord | null = hasReadableContent
          ? {
              id: makeChapterRecordId(bookId, 1),
              bookId,
              order: 1,
              title: cleanTitle,
              pageTitle: cleanTitle,
              sourceUrl: currentUrl,
              loaded: true,
              charCount,
              blockCount: blocks.length,
              blocks,
              plainText,
              updatedAt: nowIso,
            }
          : null;

        const bookRecord: LocalBookRecord = {
          id: bookId,
          title: cleanTitle,
          author: cleanAuthor,
          authors: [cleanAuthor],
          category: saveCategory || '未分类',
          format: hasReadableContent ? 'txt' : 'catalog',
          sourceKind: 'web-clipper',
          sourceName: `自定义网页 · ${extractDomainLabel(currentUrl)}`,
          sourceUrl: currentUrl,
          sourceBookId: currentUrl,
          revisionId: null,
          revisionTimestamp: null,
          license: '自定义网页保存内容（仅供个人阅读整理）',
          dynasty: null,
          summary:
            pageData?.description ||
            (plainText ? plainText.slice(0, 160) : null),
          onlineReadUrl: currentUrl,
          chapterCount: chapter ? 1 : 0,
          loadedChapterCount: chapter ? 1 : 0,
          totalChars: charCount,
          hasCover: false,
          hasOriginalFile: false,
          originalFileName: null,
          originalFileSize: null,
          importedAt: nowIso,
          updatedAt: nowIso,
        };

        const saved = await saveBookPackage({
          book: bookRecord,
          chapters: chapter ? [chapter] : [],
        });
        onSavedToShelf(saved);
        setLastSavedBook(saved);
        setSaveStatusMessage(
          hasReadableContent
            ? `已保存《${saved.title}》及正文（${charCount.toLocaleString('zh-CN')} 字）到本地书架`
            : `已将网页链接保存为书目卡片《${saved.title}》`,
        );
      }
    } catch (err) {
      setSaveStatusMessage(
        err instanceof Error ? err.message : '保存到书架失败，请稍后重试。',
      );
    } finally {
      setSavingToShelf(false);
    }
  };

  const filteredLinks = useMemo(() => {
    if (!pageData) return [];
    const kw = linkFilterKeyword.trim().toLowerCase();
    if (!kw) return pageData.links;
    return pageData.links.filter(
      (link) =>
        link.label.toLowerCase().includes(kw) ||
        link.url.toLowerCase().includes(kw),
    );
  }, [linkFilterKeyword, pageData]);

  return (
    <div className="space-y-5">
      {/* Section 1: Saved Custom Websites Manager */}
      <section
        aria-label="已保存的自定义网站"
        className="bg-white border border-[#E6E1D8] rounded-lg p-4 sm:p-5 space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-serif text-base sm:text-lg font-semibold text-[#1C1917] flex items-center gap-2">
            <Globe className="w-4 h-4 text-[#1E3A5F] shrink-0" aria-hidden="true" />
            <span>自定义网页</span>
          </h2>
          <button
            type="button"
            onClick={() => openAddSiteForm(false)}
            className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>添加自定义网站</span>
          </button>
        </div>

        {/* Saved Sites Strip */}
        {sites.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {sites.map((site) => {
              const isSelected = activeSiteId === site.id;
              return (
                <div
                  key={site.id}
                  className={`inline-flex items-center rounded-md border transition-colors ${
                    isSelected
                      ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                      : 'bg-[#FAF8F4] text-[#292524] border-[#E6E1D8] hover:border-[#1E3A5F]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectSavedSite(site)}
                    title={site.note ? `${site.url} · ${site.note}` : site.url}
                    className="px-3 min-h-[34px] text-xs font-medium whitespace-nowrap text-left"
                  >
                    {site.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`编辑 ${site.name}`}
                    onClick={() => openEditSiteForm(site)}
                    className={`px-1.5 min-h-[34px] inline-flex items-center transition-colors ${
                      isSelected
                        ? 'text-white/75 hover:text-white'
                        : 'text-[#78716C] hover:text-[#1E3A5F]'
                    }`}
                  >
                    <Pencil className="w-3 h-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除 ${site.name}`}
                    onClick={() => handleDeleteSite(site.id)}
                    className={`pr-2 pl-1 min-h-[34px] inline-flex items-center transition-colors ${
                      isSelected
                        ? 'text-white/75 hover:text-white'
                        : 'text-[#78716C] hover:text-[#991B1B]'
                    }`}
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-[#78716C]">
            尚未保存自定义网站。你可以点击右上角「添加自定义网站」，或直接在下方地址栏输入任意网址访问。
          </p>
        )}

        {/* Inline Add / Edit Site Form */}
        {siteFormOpen && (
          <form
            onSubmit={handleSaveSiteForm}
            className="pt-4 border-t border-[#ECE7DE] space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#1C1917]">
                {editingSiteId ? '编辑自定义网站' : '保存新的自定义网站'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setSiteFormOpen(false);
                  setEditingSiteId(null);
                }}
                className="text-xs text-[#78716C] hover:text-[#1C1917] inline-flex items-center gap-1"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                <span>取消</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="custom-site-name"
                  className="block text-xs font-medium text-[#44403C]"
                >
                  网站名称（选填）
                </label>
                <input
                  id="custom-site-name"
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如：豆瓣读书、技术博客、小说站点"
                  maxLength={80}
                  className="w-full px-3 min-h-[38px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="custom-site-url"
                  className="block text-xs font-medium text-[#44403C]"
                >
                  网站地址 URL（必填，支持任意网站）
                </label>
                <input
                  id="custom-site-url"
                  type="text"
                  required
                  value={formUrl}
                  onChange={(e) => setFormUrl(e.target.value)}
                  placeholder="https://example.com"
                  maxLength={1000}
                  className="w-full px-3 min-h-[38px] text-xs font-mono bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="custom-site-search-tpl"
                  className="block text-xs font-medium text-[#44403C]"
                >
                  站内搜索网址模板（选填，用 {'{query}'} 代表搜索词）
                </label>
                <input
                  id="custom-site-search-tpl"
                  type="text"
                  value={formSearchTemplate}
                  onChange={(e) => setFormSearchTemplate(e.target.value)}
                  placeholder="例如：https://example.com/search?q={query}"
                  maxLength={1000}
                  className="w-full px-3 min-h-[38px] text-xs font-mono bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="custom-site-mode"
                  className="block text-xs font-medium text-[#44403C]"
                >
                  默认浏览方式
                </label>
                <select
                  id="custom-site-mode"
                  value={formPreferredMode}
                  onChange={(e) =>
                    setFormPreferredMode(e.target.value as BrowserViewMode)
                  }
                  className="w-full px-3 min-h-[38px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                >
                  <option value="iframe">
                    内置原网页（保留网站原有搜索框、按钮与样式）
                  </option>
                  <option value="reader">
                    阅读浏览模式（适合禁止内嵌的网站或纯文本阅读）
                  </option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="custom-site-note"
                className="block text-xs font-medium text-[#44403C]"
              >
                备注（选填）
              </label>
              <input
                id="custom-site-note"
                type="text"
                value={formNote}
                onChange={(e) => setFormNote(e.target.value)}
                placeholder="记录网站用途，方便以后快速查找"
                maxLength={160}
                className="w-full px-3 min-h-[38px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
              />
            </div>

            {siteFormError && (
              <p className="text-xs text-[#991B1B]">{siteFormError}</p>
            )}

            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="px-4 min-h-[36px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
              >
                {editingSiteId ? '保存修改' : '确认保存到列表'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Section 2: Built-in Universal Web Browser Container */}
      <section
        aria-label="内置浏览器工作区"
        className="bg-white border border-[#E6E1D8] rounded-lg overflow-hidden flex flex-col"
      >
        {/* Browser Navigation & Address Toolbar */}
        <div className="p-3 sm:p-4 bg-[#FAF8F4] border-b border-[#E6E1D8] space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center gap-2.5">
            {/* Back / Forward / Reload Controls */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={!canGoBack}
                onClick={handleGoBack}
                aria-label="后退"
                title="后退"
                className="p-2 min-h-[40px] min-w-[38px] inline-flex items-center justify-center rounded-md border border-[#DDD6CA] bg-white text-[#44403C] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 transition-colors"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={!canGoForward}
                onClick={handleGoForward}
                aria-label="前进"
                title="前进"
                className="p-2 min-h-[40px] min-w-[38px] inline-flex items-center justify-center rounded-md border border-[#DDD6CA] bg-white text-[#44403C] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 transition-colors"
              >
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={!currentUrl}
                onClick={handleReload}
                aria-label="刷新页面"
                title="刷新当前页面"
                className="p-2 min-h-[40px] min-w-[38px] inline-flex items-center justify-center rounded-md border border-[#DDD6CA] bg-white text-[#44403C] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 transition-colors"
              >
                <RotateCw
                  className={`w-4 h-4 ${inspectLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {/* Address Bar Form */}
            <form
              onSubmit={handleAddressSubmit}
              className="flex-1 flex items-center gap-2 min-w-0"
            >
              <label htmlFor="custom-browser-url-input" className="sr-only">
                输入任意网站网址
              </label>
              <div className="relative flex-1 min-w-0">
                <Globe
                  className="w-4 h-4 text-[#78716C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="custom-browser-url-input"
                  type="text"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (urlInputError) setUrlInputError(null);
                  }}
                  placeholder="输入任意网站 URL，例如：zh.wikipedia.org、gutenberg.org 或任意网址…"
                  className="w-full pl-9 pr-3 min-h-[40px] text-xs sm:text-sm font-mono bg-white border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:font-sans placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F]"
                />
              </div>
              <button
                type="submit"
                className="px-4 min-h-[40px] text-xs sm:text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                访问
              </button>
            </form>

            {/* View Mode & Page Actions */}
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <div
                role="tablist"
                aria-label="切换浏览模式"
                className="inline-flex items-center rounded-md border border-[#DDD6CA] bg-white p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'iframe'}
                  onClick={() => setViewMode('iframe')}
                  className={`px-2.5 min-h-[32px] text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    viewMode === 'iframe'
                      ? 'bg-[#1E3A5F] text-white'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  内置原网页
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'reader'}
                  onClick={() => setViewMode('reader')}
                  className={`px-2.5 min-h-[32px] text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    viewMode === 'reader'
                      ? 'bg-[#1E3A5F] text-white'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  阅读浏览模式
                </button>
              </div>

              {currentUrl && (
                <>
                  {!isCurrentSiteSaved && (
                    <button
                      type="button"
                      onClick={() => openAddSiteForm(true)}
                      className="inline-flex items-center gap-1 px-3 min-h-[36px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                    >
                      <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>收藏此站</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={openSaveDrawer}
                    className="inline-flex items-center gap-1 px-3 min-h-[36px] text-xs font-medium text-[#1E3A5F] bg-white border border-[#1E3A5F]/40 hover:border-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                  >
                    <BookMarked className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>转入书架</span>
                  </button>

                  {isValidHttpUrl(currentUrl) && (
                    <a
                      href={currentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 min-h-[36px] text-xs font-medium text-[#57534E] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                    >
                      <span>新标签页</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                </>
              )}
            </div>
          </div>

          {urlInputError && (
            <p className="text-xs text-[#991B1B]">{urlInputError}</p>
          )}

          {/* Contextual In-Site Search Bar (auto-shown when site template or HTML search <form> exists) */}
          {currentUrl && hasInSiteSearch && (
            <form
              onSubmit={handleInSiteSearchSubmit}
              className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-[#E6E1D8]"
            >
              <span className="text-xs font-medium text-[#57534E] whitespace-nowrap shrink-0">
                站内快捷搜索
                <span className="text-[#78716C] font-normal">
                  （{activeSearchTemplate ? '自定义模板' : '已自动识别网页搜索框'}）
                </span>
              </span>
              <div className="relative flex-1">
                <Search
                  className="w-3.5 h-3.5 text-[#78716C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={siteSearchKeyword}
                  onChange={(e) => setSiteSearchKeyword(e.target.value)}
                  placeholder={
                    detectedPrimaryForm?.placeholder ||
                    `在 ${extractDomainLabel(currentUrl)} 内搜索关键词…`
                  }
                  className="w-full pl-8 pr-3 min-h-[36px] text-xs bg-white border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F]"
                />
              </div>
              <button
                type="submit"
                disabled={!siteSearchKeyword.trim()}
                className="px-4 min-h-[36px] text-xs font-medium text-[#1C1917] bg-[#EFECE6] hover:bg-[#E4DFD5] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                站内搜索
              </button>
            </form>
          )}
        </div>

        {/* Optional Save-to-Bookshelf Inline Drawer */}
        {saveDrawerOpen && currentUrl && (
          <form
            onSubmit={handleSavePageToShelf}
            className="p-4 sm:p-5 bg-[#F5F2EB] border-b border-[#E6E1D8] space-y-3.5"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#1C1917]">
                  转入本地书架
                </h3>
                <p className="text-xs text-[#57534E] mt-0.5 tabular-nums">
                  {pageData && pageData.blocks.length > 0
                    ? `已识别 ${pageData.blocks.length} 段（约 ${pageData.totalChars.toLocaleString('zh-CN')} 字）`
                    : '将以网页书目卡片形式保存'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSaveDrawerOpen(false)}
                className="text-xs text-[#78716C] hover:text-[#1C1917] inline-flex items-center gap-1 shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
                <span>关闭</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#1C1917]">
                <input
                  type="radio"
                  name="web-save-mode"
                  checked={saveMode === 'new'}
                  onChange={() => setSaveMode('new')}
                />
                <span>新建为独立藏书</span>
              </label>
              {existingBooks.length > 0 && (
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#1C1917]">
                  <input
                    type="radio"
                    name="web-save-mode"
                    checked={saveMode === 'append'}
                    onChange={() => setSaveMode('append')}
                  />
                  <span>追加为已有书籍的新章节</span>
                </label>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="web-save-title"
                  className="block text-xs font-medium text-[#44403C]"
                >
                  {saveMode === 'append' ? '章节标题' : '书名 / 篇名'}
                </label>
                <input
                  id="web-save-title"
                  type="text"
                  required
                  value={saveTitle}
                  onChange={(e) => setSaveTitle(e.target.value)}
                  className="w-full px-3 min-h-[38px] text-xs bg-white border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                />
              </div>

              {saveMode === 'append' ? (
                <div className="space-y-1 sm:col-span-2">
                  <label
                    htmlFor="web-save-target-book"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    选择要追加到的本地书籍
                  </label>
                  <select
                    id="web-save-target-book"
                    value={appendTargetBookId}
                    onChange={(e) => setAppendTargetBookId(e.target.value)}
                    className="w-full px-3 min-h-[38px] text-xs bg-white border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                  >
                    {existingBooks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title}（{b.author} · 当前 {b.chapterCount} 章）
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <>
                  <div className="space-y-1">
                    <label
                      htmlFor="web-save-author"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      作者 / 来源站点
                    </label>
                    <input
                      id="web-save-author"
                      type="text"
                      value={saveAuthor}
                      onChange={(e) => setSaveAuthor(e.target.value)}
                      className="w-full px-3 min-h-[38px] text-xs bg-white border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="web-save-category"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      书架分类
                    </label>
                    <select
                      id="web-save-category"
                      value={saveCategory}
                      onChange={(e) => setSaveCategory(e.target.value)}
                      className="w-full px-3 min-h-[38px] text-xs bg-white border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                    >
                      {DEFAULT_BOOK_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={savingToShelf}
                className="inline-flex items-center gap-1.5 px-4 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{savingToShelf ? '保存中…' : '确认存入本地书架'}</span>
              </button>

              {saveStatusMessage && (
                <span className="text-xs text-[#15803D] font-medium">
                  {saveStatusMessage}
                </span>
              )}

              {lastSavedBook && (
                <button
                  type="button"
                  onClick={() => onOpenLocalBook(lastSavedBook)}
                  className="text-xs font-medium text-[#1E3A5F] hover:underline whitespace-nowrap"
                >
                  立即前往书架阅读 →
                </button>
              )}
            </div>
          </form>
        )}

        {/* Embed-Blocked Smart Guidance Banner (only when site explicitly blocks iframe) */}
        {currentUrl &&
          viewMode === 'iframe' &&
          pageData &&
          !pageData.canEmbedIframe && (
            <div className="px-4 py-3 bg-[#FFFBEB] border-b border-[#E6E1D8] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-start gap-2 text-[#92400E]">
                <AlertCircle
                  className="w-4 h-4 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>
                  该网站禁止其他网页内嵌显示（因此下方原网页框可能为空白）。建议一键切换到「阅读浏览模式」继续站内搜索、点击链接和翻页，或在新标签页打开。
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('reader')}
                  className="px-3 min-h-[32px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded transition-colors whitespace-nowrap"
                >
                  切换到阅读浏览模式
                </button>
                {isValidHttpUrl(currentUrl) && (
                  <a
                    href={currentUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 min-h-[32px] inline-flex items-center gap-1 text-xs font-medium text-[#1C1917] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] rounded transition-colors whitespace-nowrap"
                  >
                    <span>新标签页打开</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>
          )}

        {/* Main Browser Viewport */}
        {!currentUrl ? (
          <div className="px-6 py-20 text-center space-y-4">
            <Globe
              className="w-9 h-9 mx-auto text-[#A8A29E]"
              aria-hidden="true"
            />
            <div className="space-y-1.5 max-w-lg mx-auto">
              <h3 className="font-serif text-lg font-semibold text-[#1C1917]">
                输入任意网站地址，立即在阅读器内浏览与搜索
              </h3>
              <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
                不限网站类型：普通网页、博客、百科、图书馆、文档站或任意自定义网址都可以直接打开。点击上方任意已保存网站，或在地址栏输入网址按回车开始。
              </p>
            </div>
          </div>
        ) : viewMode === 'iframe' ? (
          <div className="relative bg-white min-h-[68vh] flex flex-col">
            {!iframeLoaded && (
              <div className="px-4 py-2 bg-[#FAF8F4] border-b border-[#ECE7DE] flex items-center justify-between text-xs text-[#78716C]">
                <span className="inline-flex items-center gap-2">
                  <Loader2
                    className="w-3.5 h-3.5 animate-spin text-[#1E3A5F]"
                    aria-hidden="true"
                  />
                  <span>正在加载原网页：{currentUrl}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setViewMode('reader')}
                  className="text-[#1E3A5F] hover:underline whitespace-nowrap"
                >
                  如遇空白可点此切换阅读浏览模式
                </button>
              </div>
            )}

            <iframe
              key={`${currentUrl}::${iframeReloadKey}`}
              src={currentUrl}
              title={pageData?.title || currentUrl}
              onLoad={() => setIframeLoaded(true)}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              className="w-full flex-1 min-h-[68vh] border-0 bg-white"
            />
          </div>
        ) : (
          /* Universal Reader & Interactive Link/Pagination Mode */
          <div className="p-5 sm:p-6 bg-white min-h-[62vh]">
            {inspectLoading ? (
              <div className="py-16 flex flex-col items-center justify-center gap-3 text-center">
                <Loader2
                  className="w-5 h-5 animate-spin text-[#1E3A5F]"
                  aria-hidden="true"
                />
                <p className="text-sm text-[#57534E]">
                  正在加载网页内容、搜索表单与站内链接…
                </p>
              </div>
            ) : !pageData ? (
              <div className="py-14 max-w-lg mx-auto text-center space-y-4">
                <AlertCircle
                  className="w-8 h-8 mx-auto text-[#B45309]"
                  aria-hidden="true"
                />
                <div className="space-y-1.5">
                  <h3 className="font-serif text-base font-semibold text-[#1C1917]">
                    该页面暂不支持文本模式读取，但仍可正常访问
                  </h3>
                  <p className="text-xs text-[#57534E] leading-relaxed">
                    {inspectError ||
                      '目标网站可能依赖动态脚本加载或启用了人机验证。'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('iframe')}
                    className="px-4 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
                  >
                    返回内置原网页浏览
                  </button>
                  {isValidHttpUrl(currentUrl) && (
                    <a
                      href={currentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-4 min-h-[38px] text-xs font-medium text-[#1C1917] bg-[#FAF8F4] border border-[#DDD6CA] hover:border-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                    >
                      <span>在新标签页打开</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Left / Main: Readable Webpage Content */}
                <article className="lg:col-span-8 space-y-5">
                  <header className="pb-4 border-b border-[#ECE7DE] space-y-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#78716C] tabular-nums">
                      <span className="font-mono">{pageData.hostname}</span>
                      {pageData.author && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>作者：{pageData.author}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>
                        提取 {pageData.blocks.length} 段 · 约{' '}
                        {pageData.totalChars.toLocaleString('zh-CN')} 字
                      </span>
                    </div>
                    <h3 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug">
                      {pageData.title}
                    </h3>
                    {pageData.description && (
                      <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
                        {pageData.description}
                      </p>
                    )}
                  </header>

                  {/* Pagination bar at top if available */}
                  {pageData.paginationLinks.length > 0 && (
                    <nav
                      aria-label="页面分页导航"
                      className="flex flex-wrap items-center gap-1.5 text-xs"
                    >
                      <span className="text-[#78716C] mr-1">分页跳转：</span>
                      {pageData.paginationLinks.map((pg) => (
                        <button
                          key={pg.url}
                          type="button"
                          onClick={() => navigateTo(pg.url)}
                          className="px-2.5 py-1 text-xs font-medium text-[#1E3A5F] bg-[#F5F2EB] hover:bg-[#EAE5DA] rounded transition-colors whitespace-nowrap"
                        >
                          {pg.label}
                        </button>
                      ))}
                    </nav>
                  )}

                  {pageData.blocks.length > 0 ? (
                    <div className="space-y-4 font-serif text-[15px] sm:text-base text-[#292524] leading-[1.85]">
                      {pageData.blocks.map((block, index) => {
                        if (block.type === 'heading') {
                          return (
                            <h4
                              key={index}
                              className="font-serif text-base sm:text-lg font-semibold text-[#1C1917] pt-2"
                            >
                              {block.text}
                            </h4>
                          );
                        }
                        if (block.type === 'quote') {
                          return (
                            <blockquote
                              key={index}
                              className="pl-4 py-1 text-sm text-[#44403C] bg-[#FAF8F4] rounded-r"
                            >
                              {block.text}
                            </blockquote>
                          );
                        }
                        if (block.type === 'list-item') {
                          return (
                            <p
                              key={index}
                              className="text-sm sm:text-[15px] text-[#44403C] pl-3"
                            >
                              · {block.text}
                            </p>
                          );
                        }
                        return (
                          <p key={index} className="whitespace-pre-line">
                            {block.text}
                          </p>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-10 text-center space-y-2 text-xs text-[#78716C]">
                      <FileText
                        className="w-6 h-6 mx-auto text-[#A8A29E]"
                        aria-hidden="true"
                      />
                      <p>
                        当前页面以导航链接或搜索列表为主，请在右侧点击具体链接进入正文页，或切换回「内置原网页」。
                      </p>
                    </div>
                  )}

                  {/* Pagination bar at bottom if available */}
                  {pageData.paginationLinks.length > 0 && (
                    <nav
                      aria-label="底部分页导航"
                      className="pt-4 border-t border-[#ECE7DE] flex flex-wrap items-center gap-1.5 text-xs"
                    >
                      <span className="text-[#78716C] mr-1">翻页：</span>
                      {pageData.paginationLinks.map((pg) => (
                        <button
                          key={`bottom-${pg.url}`}
                          type="button"
                          onClick={() => navigateTo(pg.url)}
                          className="px-3 py-1.5 text-xs font-medium text-[#1E3A5F] bg-[#F5F2EB] hover:bg-[#EAE5DA] rounded transition-colors whitespace-nowrap"
                        >
                          {pg.label}
                        </button>
                      ))}
                    </nav>
                  )}
                </article>

                {/* Right Sidebar: Clickable Links & Search Results Navigation */}
                <aside className="lg:col-span-4 space-y-3 lg:border-l lg:border-[#ECE7DE] lg:pl-5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-[#1C1917] tabular-nums">
                      页面链接 / 搜索结果（{filteredLinks.length}）
                    </h4>
                    <span className="text-[11px] text-[#78716C]">点击直接跳转</span>
                  </div>

                  {pageData.links.length > 8 && (
                    <input
                      type="search"
                      value={linkFilterKeyword}
                      onChange={(e) => setLinkFilterKeyword(e.target.value)}
                      placeholder="筛选当前页链接关键词…"
                      className="w-full px-3 min-h-[34px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                  )}

                  {filteredLinks.length > 0 ? (
                    <ul className="divide-y divide-[#F0ECE4] max-h-[60vh] overflow-y-auto pr-1">
                      {filteredLinks.map((link) => (
                        <li key={link.url}>
                          <button
                            type="button"
                            onClick={() => navigateTo(link.url)}
                            className="w-full text-left py-2.5 text-xs text-[#292524] hover:text-[#1E3A5F] transition-colors space-y-0.5"
                          >
                            <span className="block font-medium leading-snug line-clamp-2">
                              {link.label}
                            </span>
                            <span className="block text-[11px] font-mono text-[#A8A29E] truncate">
                              {extractDomainLabel(link.url)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-[#78716C] py-4">
                      没有匹配的链接。
                    </p>
                  )}
                </aside>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
