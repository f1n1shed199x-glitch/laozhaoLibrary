import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Edit3,
  ExternalLink,
  ImagePlus,
  Loader2,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import { validateRasterCoverBlob } from '../library/coverUtils';
import {
  DEFAULT_BOOK_CATEGORIES,
  type LocalBookRecord,
  type LocalChapterMeta,
  type LocalChapterRecord,
} from '../library/types';
import {
  fetchWikisourcePage,
  isSafeWikisourceUrl,
} from '../services/wikisourceClient';
import { isSafeNlcUrl } from '../services/nlcClient';
import { isSafeOpenLibraryUrl } from '../services/openLibraryClient';
import { isSafeHttpUrl } from '../services/webClipperClient';
import { ACCESS_POLICY_META } from '../sources/nlcProvider';
import {
  deleteBook,
  getBookChaptersMeta,
  getChapterRecord,
  removeBookCover,
  updateBookCover,
  updateBookMetadata,
  upsertBookChapters,
} from '../storage/libraryDb';
import { BookCoverArt } from './BookCoverArt';

interface LocalBookDetailViewProps {
  book: LocalBookRecord;
  onBack: () => void;
  onStartReading?: () => void;
  onBookUpdated: (updated: LocalBookRecord) => void;
  onBookDeleted: (bookId: string) => void;
}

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

function formatSize(bytes: number | null): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function LocalBookDetailView({
  book,
  onBack,
  onStartReading,
  onBookUpdated,
  onBookDeleted,
}: LocalBookDetailViewProps) {
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  const [chaptersMeta, setChaptersMeta] = useState<LocalChapterMeta[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [chapterFilter, setChapterFilter] = useState('');

  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [activeChapter, setActiveChapter] = useState<LocalChapterRecord | null>(
    null,
  );
  const [loadingChapter, setLoadingChapter] = useState(false);

  // Metadata edit state
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(book.title);
  const [editAuthor, setEditAuthor] = useState(book.author);
  const [editCategory, setEditCategory] = useState(book.category);
  const [editLicense, setEditLicense] = useState(book.license);
  const [savingMeta, setSavingMeta] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Two-step delete confirmation (no window.confirm)
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Supplement missing Wikisource chapters directly into IndexedDB
  const [fetchingMissing, setFetchingMissing] = useState(false);
  const [fetchProgress, setFetchProgress] = useState<{
    done: number;
    total: number;
    currentTitle: string;
  } | null>(null);
  const stopFetchRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const loadChapterFromDb = useCallback(async (chapterId: string) => {
    setActiveChapterId(chapterId);
    setLoadingChapter(true);
    try {
      const rec = await getChapterRecord(chapterId);
      setActiveChapter(rec);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '读取本地章节正文失败。',
      );
    } finally {
      setLoadingChapter(false);
    }
  }, []);

  const refreshChaptersMeta = useCallback(
    async (selectFirstLoaded = false) => {
      setLoadingMeta(true);
      try {
        const list = await getBookChaptersMeta(book.id);
        setChaptersMeta(list);
        if (selectFirstLoaded && list.length > 0) {
          const firstLoaded = list.find((c) => c.loaded) || list[0];
          await loadChapterFromDb(firstLoaded.id);
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : '读取本地章节目录失败。',
        );
      } finally {
        setLoadingMeta(false);
      }
    },
    [book.id, loadChapterFromDb],
  );

  useEffect(() => {
    setEditTitle(book.title);
    setEditAuthor(book.author);
    setEditCategory(book.category);
    setEditLicense(book.license);
  }, [book.author, book.category, book.license, book.title]);

  useEffect(() => {
    stopFetchRef.current = true;
    abortRef.current?.abort();
    setFetchingMissing(false);
    setFetchProgress(null);
    setConfirmDelete(false);
    setEditing(false);
    setErrorMsg(null);
    setNotice(null);
    void refreshChaptersMeta(true);

    return () => {
      stopFetchRef.current = true;
      abortRef.current?.abort();
    };
  }, [book.id, refreshChaptersMeta]);

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = editTitle.trim();
    if (!cleanTitle) {
      setErrorMsg('书名不能为空。');
      return;
    }
    const cleanAuthor = editAuthor.trim() || '未知作者';
    setSavingMeta(true);
    setErrorMsg(null);

    try {
      const updated = await updateBookMetadata(book.id, {
        title: cleanTitle,
        author: cleanAuthor,
        authors: cleanAuthor
          .split(/[、,，/]/)
          .map((s) => s.trim())
          .filter(Boolean),
        category: editCategory.trim() || '未分类',
        license: editLicense.trim() || book.license,
      });
      onBookUpdated(updated);
      setEditing(false);
      setNotice('书籍信息已更新并保存到本地数据库。');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '更新本地书籍信息失败。',
      );
    } finally {
      setSavingMeta(false);
    }
  };

  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const validated = await validateRasterCoverBlob(file, file.type);
    if (!validated.ok) {
      setErrorMsg(validated.reason);
      return;
    }

    setErrorMsg(null);
    try {
      const updated = await updateBookCover(
        book.id,
        validated.blob,
        validated.mimeType,
      );
      onBookUpdated(updated);
      setNotice('封面图片已保存到本地数据库。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存封面失败。');
    }
  };

  const handleRemoveCover = async () => {
    setErrorMsg(null);
    try {
      const updated = await removeBookCover(book.id);
      onBookUpdated(updated);
      setNotice('已移除自定义封面。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '移除封面失败。');
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setErrorMsg(null);
    try {
      await deleteBook(book.id);
      onBookDeleted(book.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '删除本地书籍失败。');
      setDeleting(false);
    }
  };

  // Fetch missing Wikisource chapters and persist directly to IndexedDB
  const handleSupplementWikisource = async (count: number) => {
    if (fetchingMissing) return;
    const pending = chaptersMeta.filter((c) => !c.loaded && c.pageTitle);
    const targets = pending.slice(0, count);
    if (targets.length === 0) return;

    stopFetchRef.current = false;
    setFetchingMissing(true);
    setErrorMsg(null);
    setNotice(null);

    const controller = new AbortController();
    abortRef.current = controller;
    let savedCount = 0;

    for (let i = 0; i < targets.length; i += 1) {
      if (stopFetchRef.current || controller.signal.aborted) break;
      const target = targets[i];
      setFetchProgress({
        done: i,
        total: targets.length,
        currentTitle: target.title,
      });

      try {
        const res = await fetchWikisourcePage(target.pageTitle!, controller.signal);
        if (controller.signal.aborted) break;

        const plainText =
          res.page.plainText ?? res.page.blocks.map((b) => b.text).join('\n\n');
        const chapterRec: LocalChapterRecord = {
          id: target.id,
          bookId: book.id,
          order: target.order,
          title: target.title,
          pageTitle: res.page.title,
          sourceUrl: res.page.sourceUrl,
          loaded: true,
          charCount: res.page.charCount,
          blockCount: res.page.blockCount,
          blocks: res.page.blocks,
          plainText,
          updatedAt: res.meta.timestamp,
        };

        const updatedBook = await upsertBookChapters(book.id, [chapterRec]);
        onBookUpdated(updatedBook);
        savedCount += 1;

        setChaptersMeta((prev) =>
          prev.map((c) =>
            c.id === target.id
              ? {
                  ...c,
                  loaded: true,
                  charCount: chapterRec.charCount,
                  blockCount: chapterRec.blockCount,
                }
              : c,
          ),
        );

        if (activeChapterId === target.id) {
          setActiveChapter(chapterRec);
        }
      } catch (err) {
        if (controller.signal.aborted) break;
        setErrorMsg(
          `补抓「${target.title}」时中断：${
            err instanceof Error ? err.message : '网络请求失败'
          }`,
        );
        break;
      }

      setFetchProgress({
        done: i + 1,
        total: targets.length,
        currentTitle: target.title,
      });

      if (i + 1 < targets.length && !stopFetchRef.current) {
        await new Promise((resolve) => setTimeout(resolve, 260));
      }
    }

    setFetchingMissing(false);
    if (savedCount > 0) {
      setNotice(`已补抓并持久化保存 ${savedCount} 章正文到本地数据库。`);
    }
  };

  const pendingWikisourceCount = useMemo(
    () => chaptersMeta.filter((c) => !c.loaded && Boolean(c.pageTitle)).length,
    [chaptersMeta],
  );

  const filteredChapters = useMemo(() => {
    const q = chapterFilter.trim().toLowerCase();
    if (!q) return chaptersMeta;
    return chaptersMeta.filter(
      (c) =>
        c.title.toLowerCase().includes(q) || String(c.order).includes(q),
    );
  }, [chapterFilter, chaptersMeta]);

  const activeIdx = useMemo(
    () => chaptersMeta.findIndex((c) => c.id === activeChapterId),
    [activeChapterId, chaptersMeta],
  );

  const safeSourceUrl =
    book.sourceUrl &&
    (isSafeWikisourceUrl(book.sourceUrl) ||
      isSafeNlcUrl(book.sourceUrl) ||
      isSafeOpenLibraryUrl(book.sourceUrl) ||
      (book.sourceKind === 'web-clipper' && isSafeHttpUrl(book.sourceUrl)))
      ? book.sourceUrl
      : undefined;

  const safeOnlineReadUrl =
    book.onlineReadUrl &&
    (isSafeNlcUrl(book.onlineReadUrl) || isSafeOpenLibraryUrl(book.onlineReadUrl))
      ? book.onlineReadUrl
      : undefined;

  return (
    <div className="space-y-5">
      {/* Top Back & Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#1E3A5F] hover:underline min-h-[40px] whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>返回我的书架</span>
          </button>
          {onStartReading && book.loadedChapterCount > 0 && (
            <button
              type="button"
              onClick={onStartReading}
              className="inline-flex items-center gap-1.5 px-3.5 min-h-[36px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
            >
              <span>开始阅读</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEditing((v) => !v);
              setConfirmDelete(false);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
          >
            <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{editing ? '取消编辑' : '编辑信息'}</span>
          </button>

          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-[#991B1B] bg-white border border-[#E5C5C5] hover:bg-[#FEF2F2] rounded-md transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>删除书籍</span>
            </button>
          ) : (
            <div className="inline-flex items-center gap-1.5 bg-[#FEF2F2] border border-[#E5C5C5] rounded-md px-2.5 py-1">
              <span className="text-xs text-[#991B1B] font-medium">
                确认从本地数据库删除？
              </span>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDelete()}
                className="px-2.5 min-h-[30px] text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded whitespace-nowrap"
              >
                {deleting ? '删除中…' : '确认删除'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="px-2 min-h-[30px] text-xs text-[#57534E] hover:text-[#1C1917]"
              >
                取消
              </button>
            </div>
          )}
        </div>
      </div>

      {notice && (
        <div className="bg-white border border-[#C6DFCD] rounded-lg px-4 py-3 text-xs sm:text-sm text-[#15803D]">
          {notice}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="bg-white border border-[#E5C5C5] rounded-lg px-4 py-3 flex items-start gap-2 text-xs sm:text-sm text-[#991B1B]"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Book Overview & Cover Card */}
      <section className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-6 items-start">
          {/* Cover column */}
          <div className="sm:col-span-3 max-w-[190px] w-full mx-auto sm:mx-0 space-y-2">
            <BookCoverArt
              bookId={book.id}
              title={book.title}
              author={book.author}
              format={book.format}
              category={book.category}
              hasCover={book.hasCover}
              coverRevision={book.updatedAt}
            />
            <input
              ref={coverInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              onChange={(e) => void handleCoverUpload(e)}
              className="sr-only"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => coverInputRef.current?.click()}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 min-h-[36px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded transition-colors whitespace-nowrap"
              >
                <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{book.hasCover ? '更换封面' : '上传封面'}</span>
              </button>
              {book.hasCover && (
                <button
                  type="button"
                  onClick={() => void handleRemoveCover()}
                  className="px-2.5 min-h-[36px] text-xs text-[#78716C] hover:text-[#991B1B] border border-[#DDD6CA] rounded"
                >
                  移除
                </button>
              )}
            </div>
          </div>

          {/* Metadata or Edit Form column */}
          <div className="sm:col-span-9 space-y-4">
            {editing ? (
              <form
                onSubmit={(e) => void handleSaveMetadata(e)}
                className="space-y-3.5"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label
                      htmlFor="edit-title"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      书名
                    </label>
                    <input
                      id="edit-title"
                      type="text"
                      required
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="edit-author"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      作者
                    </label>
                    <input
                      id="edit-author"
                      type="text"
                      value={editAuthor}
                      onChange={(e) => setEditAuthor(e.target.value)}
                      className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label
                      htmlFor="edit-category"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      分类（可选或直接输入）
                    </label>
                    <input
                      id="edit-category"
                      list="local-category-presets"
                      type="text"
                      value={editCategory}
                      onChange={(e) => setEditCategory(e.target.value)}
                      className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                    <datalist id="local-category-presets">
                      {DEFAULT_BOOK_CATEGORIES.map((c) => (
                        <option key={c} value={c} />
                      ))}
                    </datalist>
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="edit-license"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      来源与版权说明
                    </label>
                    <input
                      id="edit-license"
                      type="text"
                      value={editLicense}
                      onChange={(e) => setEditLicense(e.target.value)}
                      className="w-full px-3 min-h-[40px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#44403C] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={savingMeta}
                    className="px-4 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md"
                  >
                    {savingMeta ? '保存中…' : '保存修改'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="px-3 min-h-[38px] text-xs text-[#57534E] hover:text-[#1C1917]"
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div className="space-y-1.5">
                  <h2 className="font-serif text-2xl font-semibold text-[#1C1917] leading-snug">
                    {book.title}
                  </h2>
                  <p className="text-sm text-[#44403C]">
                    作者：<strong className="font-medium text-[#1C1917]">{book.author}</strong>
                    {book.dynasty ? ` · ${book.dynasty}` : ''}
                    <span className="mx-2 text-[#D6D0C4]" aria-hidden="true">·</span>
                    分类：{book.category}
                  </p>
                </div>

                {book.summary && (
                  <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
                    {book.summary}
                  </p>
                )}

                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 pt-2 border-t border-[#EFECE6] text-xs text-[#57534E] tabular-nums">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#78716C]">本地持久化章节</dt>
                    <dd className="font-mono font-medium text-[#1C1917]">
                      {book.loadedChapterCount} / {book.chapterCount} 章
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#78716C]">已保存正文字数</dt>
                    <dd className="font-mono font-medium text-[#1C1917]">
                      {book.totalChars.toLocaleString('zh-CN')} 字
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#78716C]">书源 / 格式</dt>
                    <dd className="text-[#1C1917]">
                      {book.sourceName} ({book.format.toUpperCase()})
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#78716C]">导入时间</dt>
                    <dd className="font-mono">{formatDateTime(book.importedAt)}</dd>
                  </div>
                  {book.publisher && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#78716C]">出版社 / 出版者</dt>
                      <dd className="text-[#1C1917] text-right">{book.publisher}</dd>
                    </div>
                  )}
                  {book.publicationYear && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#78716C]">出版时间</dt>
                      <dd className="font-mono text-[#1C1917]">{book.publicationYear}</dd>
                    </div>
                  )}
                  {book.isbn && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#78716C]">ISBN</dt>
                      <dd className="font-mono text-[#1C1917]">{book.isbn}</dd>
                    </div>
                  )}
                  {book.classification && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#78716C]">分类号</dt>
                      <dd className="font-mono text-[#1C1917]">{book.classification}</dd>
                    </div>
                  )}
                  {book.holdings && (
                    <div className="sm:col-span-2 flex justify-between gap-3">
                      <dt className="text-[#78716C] shrink-0">馆藏 / 索书号</dt>
                      <dd className="text-[#1C1917] text-right break-words">
                        {book.holdings}
                      </dd>
                    </div>
                  )}
                  {book.originalFileName && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#78716C]">保留原始文件</dt>
                      <dd className="truncate max-w-[220px]" title={book.originalFileName}>
                        {book.originalFileName} ({formatSize(book.originalFileSize)})
                      </dd>
                    </div>
                  )}
                  {book.revisionId && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#78716C]">维基文库修订</dt>
                      <dd className="font-mono">
                        #{book.revisionId}
                        {book.revisionTimestamp
                          ? ` · ${formatDateTime(book.revisionTimestamp)}`
                          : ''}
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="pt-2 border-t border-[#EFECE6] flex flex-wrap items-center justify-between gap-2 text-xs text-[#78716C]">
                  <span className="break-words">
                    {book.accessType ? (
                      <>
                        <strong
                          className={`font-medium ${ACCESS_POLICY_META[book.accessType].toneClass}`}
                        >
                          {ACCESS_POLICY_META[book.accessType].label}
                        </strong>
                        <span className="mx-1.5 text-[#D6D0C4]" aria-hidden="true">·</span>
                      </>
                    ) : null}
                    版权与来源：{book.license}
                  </span>
                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    {safeOnlineReadUrl && (
                      <a
                        href={safeOnlineReadUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-[#1E3A5F] hover:underline whitespace-nowrap"
                      >
                        <span>前往官方在线阅览</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                    {safeSourceUrl && (
                      <a
                        href={safeSourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#1E3A5F] hover:underline whitespace-nowrap"
                      >
                        <span>查看原始来源页</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Supplement missing Wikisource chapters if partially imported */}
      {book.format === 'wikisource' && pendingWikisourceCount > 0 && (
        <section className="bg-white border border-[#E6E1D8] rounded-lg px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs sm:text-sm text-[#44403C] tabular-nums">
            {fetchingMissing && fetchProgress ? (
              <span className="inline-flex items-center gap-2 text-[#1E3A5F]">
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>
                  正在补全章节：{fetchProgress.done}/
                  {fetchProgress.total}（{fetchProgress.currentTitle}）
                </span>
              </span>
            ) : (
              <span>
                尚有{' '}
                <strong className="font-mono text-[#1C1917]">
                  {pendingWikisourceCount}
                </strong>{' '}
                章未下载正文
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {fetchingMissing ? (
              <button
                type="button"
                onClick={() => {
                  stopFetchRef.current = true;
                  abortRef.current?.abort();
                }}
                className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-[#991B1B] bg-white border border-[#E5C5C5] rounded-md whitespace-nowrap"
              >
                <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                <span>停止补抓</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void handleSupplementWikisource(
                      Math.min(5, pendingWikisourceCount),
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md whitespace-nowrap"
                >
                  <CloudDownload className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    补抓下 {Math.min(5, pendingWikisourceCount)} 章到本地
                  </span>
                </button>
                {pendingWikisourceCount > 5 && pendingWikisourceCount <= 25 && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleSupplementWikisource(pendingWikisourceCount)
                    }
                    className="px-3.5 min-h-[38px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md whitespace-nowrap"
                  >
                    补抓全部剩余（{pendingWikisourceCount} 章）
                  </button>
                )}
              </>
            )}
          </div>
        </section>
      )}

      {/* Catalog-only notice when book is an NLC catalog entry without local chapters */}
      {book.format === 'catalog' && chaptersMeta.length === 0 ? (
        <section className="bg-white border border-[#E6E1D8] rounded-lg p-6 space-y-3">
          <h3 className="font-serif text-base font-semibold text-[#1C1917]">
            外部书目收藏
          </h3>
          <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
            来源：{book.sourceName}。点击下方链接前往原站查看。
          </p>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {safeOnlineReadUrl && (
              <a
                href={safeOnlineReadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
              >
                <span>前往官方在线阅览</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
            {safeSourceUrl && (
              <a
                href={safeSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
              >
                <span>打开官方书目详情页</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
          </div>
        </section>
      ) : (
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <section
          aria-label="已保存章节列表"
          className="xl:col-span-4 bg-white border border-[#E6E1D8] rounded-lg overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-[#EFECE6] bg-[#FCFBF8] space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <h3 className="font-semibold text-[#1C1917]">
                目录
              </h3>
              <span className="font-mono tabular-nums text-[#78716C]">
                {filteredChapters.length} / {chaptersMeta.length}
              </span>
            </div>
            {chaptersMeta.length > 12 && (
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-[#78716C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={chapterFilter}
                  onChange={(e) => setChapterFilter(e.target.value)}
                  placeholder="筛选本地章节…"
                  className="w-full pl-8 pr-3 min-h-[36px] text-xs bg-white border border-[#DDD6CA] rounded text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F]"
                />
              </div>
            )}
          </div>

          {loadingMeta ? (
            <div className="p-5 flex items-center gap-2 text-xs text-[#78716C]">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>正在从本地数据库读取目录…</span>
            </div>
          ) : (
            <ul className="divide-y divide-[#EFECE6] max-h-[540px] overflow-y-auto">
              {filteredChapters.map((ch) => {
                const isSelected = activeChapterId === ch.id;
                return (
                  <li key={ch.id}>
                    <button
                      type="button"
                      onClick={() => void loadChapterFromDb(ch.id)}
                      className={`w-full text-left px-4 py-3 transition-colors flex flex-col gap-1 ${
                        isSelected ? 'bg-[#F3F6FA]' : 'hover:bg-[#FAF8F4]'
                      }`}
                    >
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
                      <span className="text-xs tabular-nums">
                        {ch.loaded ? (
                          <span className="text-[#15803D]">
                            已持久化 · {ch.charCount.toLocaleString('zh-CN')} 字
                          </span>
                        ) : (
                          <span className="text-[#A8A29E]">
                            仅目录（正文尚未下载）
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          aria-label="本地章节正文检视"
          className="xl:col-span-8 bg-white border border-[#E6E1D8] rounded-lg overflow-hidden"
        >
          <div className="px-5 py-3 border-b border-[#EFECE6] bg-[#FCFBF8] flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-[#57534E]">
              正文阅读
            </span>
            {chaptersMeta.length > 1 && activeIdx !== -1 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={activeIdx <= 0}
                  onClick={() => {
                    if (activeIdx > 0) {
                      void loadChapterFromDb(chaptersMeta[activeIdx - 1].id);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 min-h-[34px] text-xs font-medium rounded border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>上一章</span>
                </button>
                <button
                  type="button"
                  disabled={activeIdx >= chaptersMeta.length - 1}
                  onClick={() => {
                    if (activeIdx < chaptersMeta.length - 1) {
                      void loadChapterFromDb(chaptersMeta[activeIdx + 1].id);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 min-h-[34px] text-xs font-medium rounded border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
                >
                  <span>下一章</span>
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          <div className="p-5 sm:p-7">
            {loadingChapter ? (
              <div className="py-10 flex items-center gap-2 text-sm text-[#57534E]">
                <Loader2 className="w-4 h-4 animate-spin text-[#1E3A5F]" aria-hidden="true" />
                <span>正在加载章节…</span>
              </div>
            ) : !activeChapter ? (
              <p className="py-10 text-center text-sm text-[#78716C]">
                请选择左侧章节查看本地存储的正文。
              </p>
            ) : !activeChapter.loaded ? (
              <div className="py-10 text-center space-y-3">
                <p className="text-sm text-[#44403C]">
                  「{activeChapter.title}」当前仅保存了章节目录，正文尚未抓取到本地。
                </p>
                {activeChapter.pageTitle && (
                  <button
                    type="button"
                    disabled={fetchingMissing}
                    onClick={async () => {
                      if (!activeChapter.pageTitle) return;
                      setFetchingMissing(true);
                      setErrorMsg(null);
                      try {
                        const res = await fetchWikisourcePage(
                          activeChapter.pageTitle,
                        );
                        const plainText =
                          res.page.plainText ??
                          res.page.blocks.map((b) => b.text).join('\n\n');
                        const updatedCh: LocalChapterRecord = {
                          ...activeChapter,
                          loaded: true,
                          charCount: res.page.charCount,
                          blockCount: res.page.blockCount,
                          blocks: res.page.blocks,
                          plainText,
                          updatedAt: res.meta.timestamp,
                        };
                        const updatedBook = await upsertBookChapters(book.id, [
                          updatedCh,
                        ]);
                        onBookUpdated(updatedBook);
                        setActiveChapter(updatedCh);
                        setChaptersMeta((prev) =>
                          prev.map((c) =>
                            c.id === updatedCh.id
                              ? {
                                  ...c,
                                  loaded: true,
                                  charCount: updatedCh.charCount,
                                  blockCount: updatedCh.blockCount,
                                }
                              : c,
                          ),
                        );
                      } catch (err) {
                        setErrorMsg(
                          err instanceof Error ? err.message : '抓取本章失败。',
                        );
                      } finally {
                        setFetchingMissing(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md"
                  >
                    <CloudDownload className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>立即抓取本章并持久化到本地</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-5">
                <header className="pb-4 border-b border-[#EFECE6] space-y-1">
                  <h3 className="font-serif text-xl font-semibold text-[#1C1917]">
                    {activeChapter.title}
                  </h3>
                  <p className="text-xs text-[#78716C] tabular-nums">
                    第 {activeChapter.order} 章 · 约{' '}
                    {activeChapter.charCount.toLocaleString('zh-CN')} 字 ·{' '}
                    {activeChapter.blockCount} 段 · 保存于{' '}
                    {formatDateTime(activeChapter.updatedAt)}
                  </p>
                </header>

                <div className="reading-prose max-w-prose text-[15px] sm:text-[16px] text-[#1C1917] space-y-4">
                  {activeChapter.blocks.map((block, idx) => {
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
              </div>
            )}
          </div>
        </section>
      </div>
      )}
    </div>
  );
}
