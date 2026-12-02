import { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  BookMarked,
  FileUp,
  Loader2,
  Search,
} from 'lucide-react';
import type {
  LibrarySortBy,
  LibraryStorageStats,
  LocalBookRecord,
} from '../library/types';
import { BookCoverArt } from './BookCoverArt';

interface LibraryShelfViewProps {
  books: LocalBookRecord[];
  stats: LibraryStorageStats | null;
  loading: boolean;
  onSelectBook: (book: LocalBookRecord) => void;
  onOpenImportModal: () => void;
  onGoToCatalog: () => void;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function formatUsage(bytes: number | null): string {
  if (bytes === null) return '本地存储';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function LibraryShelfView({
  books,
  stats,
  loading,
  onSelectBook,
  onOpenImportModal,
  onGoToCatalog,
}: LibraryShelfViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('全部');
  const [sortBy, setSortBy] = useState<LibrarySortBy>('importedAt_desc');

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of books) {
      const cat = b.category || '未分类';
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
    return [
      { name: '全部', count: books.length },
      ...Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => ({ name, count })),
    ];
  }, [books]);

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = books.filter((b) => {
      if (activeCategory !== '全部' && (b.category || '未分类') !== activeCategory) {
        return false;
      }
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        (b.category || '').toLowerCase().includes(q) ||
        (b.summary || '').toLowerCase().includes(q) ||
        (b.sourceName || '').toLowerCase().includes(q)
      );
    });

    const collator = new Intl.Collator('zh-CN');
    return [...list].sort((a, b) => {
      if (sortBy === 'importedAt_desc') {
        return b.importedAt.localeCompare(a.importedAt);
      }
      if (sortBy === 'importedAt_asc') {
        return a.importedAt.localeCompare(b.importedAt);
      }
      if (sortBy === 'title_asc') {
        return collator.compare(a.title, b.title);
      }
      return collator.compare(a.author, b.author);
    });
  }, [activeCategory, books, searchQuery, sortBy]);

  return (
    <div className="space-y-6">
      {/* Header Summary Strip */}
      <section className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-[#78716C]">
            第三阶段 · 浏览器 IndexedDB 持久化书架
          </p>
          <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917]">
            个人本地藏书架
          </h2>
          <p className="text-xs sm:text-sm text-[#57534E] tabular-nums">
            共 {books.length} 本藏书
            <span className="mx-2 text-[#D6D0C4]" aria-hidden="true">·</span>
            已持久化 {(stats?.chapterCount ?? 0).toLocaleString('zh-CN')} 章正文
            <span className="mx-2 text-[#D6D0C4]" aria-hidden="true">·</span>
            约 {(stats?.totalChars ?? 0).toLocaleString('zh-CN')} 字
            {stats?.usageBytes !== null && stats?.usageBytes !== undefined && (
              <>
                <span className="mx-2 text-[#D6D0C4]" aria-hidden="true">·</span>
                本地空间 {formatUsage(stats.usageBytes)}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onGoToCatalog}
            className="inline-flex items-center gap-1.5 px-4 min-h-[42px] text-sm font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
          >
            <Search className="w-4 h-4" aria-hidden="true" />
            <span>从维基文库导入</span>
          </button>
          <button
            type="button"
            onClick={onOpenImportModal}
            className="inline-flex items-center gap-1.5 px-4 min-h-[42px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
          >
            <FileUp className="w-4 h-4" aria-hidden="true" />
            <span>上传 EPUB / TXT</span>
          </button>
        </div>
      </section>

      {/* Filter, Search & Sort Controls */}
      {books.length > 0 && (
        <section
          aria-label="书架筛选与排序"
          className="space-y-3"
        >
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索本地书名、作者、分类或简介…"
                className="w-full pl-10 pr-4 min-h-[42px] text-sm bg-white border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F]"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <ArrowUpDown
                className="w-4 h-4 text-[#78716C] shrink-0"
                aria-hidden="true"
              />
              <label htmlFor="shelf-sort" className="sr-only">
                排序方式
              </label>
              <select
                id="shelf-sort"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as LibrarySortBy)}
                className="px-3 min-h-[42px] text-sm bg-white border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
              >
                <option value="importedAt_desc">按导入时间（最新）</option>
                <option value="importedAt_asc">按导入时间（最早）</option>
                <option value="title_asc">按书名（A–Z / 拼音）</option>
                <option value="author_asc">按作者（A–Z / 拼音）</option>
              </select>
            </div>
          </div>

          {categories.length > 1 && (
            <div
              role="tablist"
              aria-label="按分类筛选"
              className="flex flex-wrap items-center gap-1.5"
            >
              {categories.map((cat) => {
                const isActive = activeCategory === cat.name;
                return (
                  <button
                    key={cat.name}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveCategory(cat.name)}
                    className={`px-3 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                      isActive
                        ? 'bg-[#1E3A5F] text-white'
                        : 'bg-white border border-[#E6E1D8] text-[#57534E] hover:text-[#1C1917] hover:border-[#CBC3B6]'
                    }`}
                  >
                    {cat.name} ({cat.count})
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Bookshelf Content */}
      {loading ? (
        <div className="bg-white border border-[#E6E1D8] rounded-lg p-12 flex items-center justify-center gap-2.5 text-sm text-[#57534E]">
          <Loader2 className="w-4 h-4 animate-spin text-[#1E3A5F]" aria-hidden="true" />
          <span>正在加载本地 IndexedDB 书库…</span>
        </div>
      ) : books.length === 0 ? (
        <div className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-16 text-center space-y-4">
          <BookMarked className="w-9 h-9 mx-auto text-[#A8A29E]" aria-hidden="true" />
          <div className="space-y-1.5 max-w-md mx-auto">
            <h3 className="font-serif text-lg font-semibold text-[#1C1917]">
              本地书架还没有藏书
            </h3>
            <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
              你可以直接上传设备中的 EPUB 或 TXT 电子书，也可以在「书源检索」中将中文维基文库的公开典籍导入到本地书架。所有数据仅保存在当前浏览器的 IndexedDB 中，刷新或重开浏览器依然保留。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onOpenImportModal}
              className="inline-flex items-center gap-1.5 px-5 min-h-[42px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md transition-colors whitespace-nowrap"
            >
              <FileUp className="w-4 h-4" aria-hidden="true" />
              <span>上传本地 EPUB / TXT</span>
            </button>
            <button
              type="button"
              onClick={onGoToCatalog}
              className="inline-flex items-center gap-1.5 px-5 min-h-[42px] text-sm font-medium text-[#1C1917] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
            >
              <Search className="w-4 h-4" aria-hidden="true" />
              <span>前往中文维基文库找书</span>
            </button>
          </div>
        </div>
      ) : filteredBooks.length === 0 ? (
        <div className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-12 text-center space-y-2">
          <p className="text-sm font-medium text-[#1C1917]">
            没有符合当前筛选条件的本地书籍
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setActiveCategory('全部');
            }}
            className="text-xs font-medium text-[#1E3A5F] hover:underline"
          >
            重置搜索与分类筛选
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-5">
          {filteredBooks.map((book) => (
            <button
              key={book.id}
              type="button"
              onClick={() => onSelectBook(book)}
              className="group text-left bg-white border border-[#E6E1D8] hover:border-[#1E3A5F] rounded-lg p-3.5 sm:p-4 flex flex-col gap-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
            >
              <BookCoverArt
                bookId={book.id}
                title={book.title}
                author={book.author}
                format={book.format}
                category={book.category}
                hasCover={book.hasCover}
                coverRevision={book.updatedAt}
              />

              <div className="space-y-1 min-w-0 flex-1 flex flex-col">
                <h3 className="font-serif text-sm sm:text-base font-semibold text-[#1C1917] group-hover:text-[#1E3A5F] transition-colors line-clamp-2 leading-snug">
                  {book.title}
                </h3>
                <p className="text-xs text-[#57534E] truncate">{book.author}</p>

                <div className="mt-auto pt-2 text-[11px] text-[#78716C] tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <span>{book.category}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {book.format === 'catalog'
                      ? '书目收藏'
                      : `${book.loadedChapterCount}/${book.chapterCount} 章`}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{formatDate(book.importedAt)}</span>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
