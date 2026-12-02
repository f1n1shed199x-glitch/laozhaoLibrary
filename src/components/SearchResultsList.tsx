import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { isSafeWikisourceUrl } from '../services/wikisourceClient';
import type {
  DetailedApiError,
  WikisourceSearchResponse,
  WikisourceSearchResult,
} from '../types/wikisource';

interface SearchResultsListProps {
  response: WikisourceSearchResponse | null;
  loading: boolean;
  error: DetailedApiError | null;
  selectedTitle: string | null;
  onSelectResult: (result: WikisourceSearchResult) => void;
  onSelectParentBook?: (bookTitle: string) => void;
  onPageChange?: (nextOffset: number) => void;
  emptyPrompt?: string;
  actionLabel?: string;
  activeActionLabel?: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function formatDate(iso: string | null): string {
  if (!iso) return '未知时间';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '未知时间';
  return date.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

export function SearchResultsList({
  response,
  loading,
  error,
  selectedTitle,
  onSelectResult,
  onSelectParentBook,
  onPageChange,
  emptyPrompt = '点击上方按钮执行真实检索后，结果将显示在此处。',
  actionLabel = '获取正文',
  activeActionLabel = '正在查看',
}: SearchResultsListProps) {
  if (loading) {
    return (
      <div className="bg-white border border-[#E6E1D8] rounded-lg divide-y divide-[#EFECE6]">
        <div className="px-5 py-4 flex items-center gap-2.5 text-sm text-[#57534E]">
          <Loader2 className="w-4 h-4 animate-spin text-[#1E3A5F]" aria-hidden="true" />
          <span>正在通过 Pages Functions 请求中文维基文库检索结果…</span>
        </div>
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="px-5 py-4 space-y-2.5">
            <div className="h-5 w-2/5 bg-[#EFECE6] rounded" />
            <div className="h-3.5 w-full bg-[#F5F2EC] rounded" />
            <div className="h-3.5 w-4/5 bg-[#F5F2EC] rounded" />
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-white border border-[#E5C5C5] rounded-lg p-5 space-y-2">
        <div className="flex items-center gap-2 text-[#991B1B] font-medium text-sm">
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>检索失败 · {error.stageLabel}</span>
        </div>
        <p className="text-sm text-[#44403C]">{error.message}</p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-[#78716C] pt-1">
          <span>错误代码: {error.code}</span>
          {error.httpStatus !== null && (
            <>
              <span aria-hidden="true">·</span>
              <span>HTTP {error.httpStatus}</span>
            </>
          )}
          {error.upstreamStatus !== null && (
            <>
              <span aria-hidden="true">·</span>
              <span>上游状态 {error.upstreamStatus}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>耗时 {error.clientDurationMs} ms</span>
        </div>
        {error.detail && (
          <p className="text-xs font-mono text-[#78716C] break-all pt-1">
            详情: {error.detail}
          </p>
        )}
      </div>
    );
  }

  if (!response) {
    return (
      <div className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-10 text-center space-y-2">
        <p className="text-sm text-[#57534E]">{emptyPrompt}</p>
      </div>
    );
  }

  const { pagination, results, meta, query, clientDurationMs } = response;
  const startIndex = results.length > 0 ? pagination.offset + 1 : 0;
  const endIndex = pagination.offset + results.length;
  const canPrev = pagination.offset > 0;
  const canNext = pagination.hasMore && pagination.nextOffset !== null;

  return (
    <section
      aria-label="维基文库检索结果"
      className="bg-white border border-[#E6E1D8] rounded-lg overflow-hidden"
    >
      <div className="px-5 py-3.5 border-b border-[#EFECE6] flex flex-wrap items-center justify-between gap-2 bg-[#FCFBF8]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#57534E] tabular-nums">
          <span className="font-medium text-[#1C1917]">
            「{query}」共找到 {pagination.totalHits.toLocaleString('zh-CN')} 条真实结果
          </span>
          <span aria-hidden="true">·</span>
          <span>
            当前显示 {startIndex}–{endIndex}
          </span>
        </div>
        <div className="flex items-center gap-x-2 text-xs font-mono tabular-nums text-[#78716C]">
          <span>端到端 {clientDurationMs} ms</span>
          <span aria-hidden="true">·</span>
          <span>上游 {meta.upstreamDurationMs} ms</span>
        </div>
      </div>

      {results.length === 0 ? (
        <div className="px-6 py-12 text-center space-y-1.5">
          <p className="text-sm font-medium text-[#1C1917]">
            中文维基文库中未找到与「{query}」匹配的公开条目
          </p>
          <p className="text-xs text-[#78716C]">
            可以尝试更简短的书名、作者名，或繁简体对照词（如「紅樓夢」「史記」「論語」）。
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[#EFECE6]">
          {results.map((item) => {
            const isSelected = selectedTitle === item.title;
            const safeHref = isSafeWikisourceUrl(item.sourceUrl)
              ? item.sourceUrl
              : undefined;

            return (
              <li
                key={`${item.pageId}-${item.title}`}
                className={`transition-colors duration-150 ${
                  isSelected ? 'bg-[#F3F6FA]' : 'hover:bg-[#FAF8F4]'
                }`}
              >
                <div className="px-5 py-4 flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onSelectResult(item)}
                      className="text-left group flex-1 min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F] rounded"
                    >
                      <h3 className="font-serif text-base font-semibold text-[#1C1917] group-hover:text-[#1E3A5F] transition-colors break-words">
                        {item.title}
                      </h3>
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectResult(item)}
                      className={`inline-flex items-center gap-1.5 px-3 min-h-[36px] text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F] ${
                        isSelected
                          ? 'bg-[#1E3A5F] text-white'
                          : 'border border-[#DDD6CA] text-[#292524] bg-white hover:border-[#1E3A5F] hover:text-[#1E3A5F]'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isSelected ? activeActionLabel : actionLabel}</span>
                    </button>
                  </div>

                  {item.snippetTokens.length > 0 && (
                    <p className="text-sm text-[#44403C] leading-relaxed line-clamp-3">
                      {item.snippetTokens.map((token, idx) =>
                        token.match ? (
                          <mark
                            key={idx}
                            className="bg-[#E8EFF7] text-[#1E3A5F] font-medium px-0.5 rounded-xs"
                          >
                            {token.text}
                          </mark>
                        ) : (
                          <span key={idx}>{token.text}</span>
                        ),
                      )}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs text-[#78716C] tabular-nums">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {item.isSubpage && onSelectParentBook ? (
                        <button
                          type="button"
                          onClick={() => onSelectParentBook(item.bookTitle)}
                          className="text-[#1E3A5F] hover:underline font-medium whitespace-nowrap"
                        >
                          解析整书：{item.bookTitle}
                        </button>
                      ) : (
                        <span>书名：{item.bookTitle}</span>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>约 {item.wordCount.toLocaleString('zh-CN')} 字</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(item.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>修订 {formatDate(item.updatedAt)}</span>
                    </div>

                    {safeHref && (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0"
                      >
                        <span>维基文库原页</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {onPageChange && results.length > 0 && (canPrev || canNext) && (
        <div className="px-5 py-3 border-t border-[#EFECE6] bg-[#FCFBF8] flex items-center justify-between gap-3">
          <span className="text-xs text-[#78716C] tabular-nums">
            第 {Math.floor(pagination.offset / pagination.limit) + 1} 页 · 每页{' '}
            {pagination.limit} 条
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canPrev}
              onClick={() =>
                onPageChange(Math.max(0, pagination.offset - pagination.limit))
              }
              className="inline-flex items-center gap-1 px-3 min-h-[38px] text-xs font-medium rounded-md border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>上一页</span>
            </button>
            <button
              type="button"
              disabled={!canNext || pagination.nextOffset === null}
              onClick={() => {
                if (pagination.nextOffset !== null) {
                  onPageChange(pagination.nextOffset);
                }
              }}
              className="inline-flex items-center gap-1 px-3 min-h-[38px] text-xs font-medium rounded-md border border-[#DDD6CA] bg-white text-[#292524] hover:border-[#1E3A5F] hover:text-[#1E3A5F] disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0"
            >
              <span>下一页</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
