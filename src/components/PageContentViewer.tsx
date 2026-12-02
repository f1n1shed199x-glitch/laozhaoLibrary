import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  ExternalLink,
  List,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { isSafeWikisourceUrl } from '../services/wikisourceClient';
import type {
  DetailedApiError,
  WikisourcePageResponse,
} from '../types/wikisource';

interface PageContentViewerProps {
  requestedTitle: string | null;
  response: WikisourcePageResponse | null;
  loading: boolean;
  error: DetailedApiError | null;
  onSelectTitle: (title: string) => void;
  onRetry: () => void;
  onCloseMobile?: () => void;
}

export function PageContentViewer({
  requestedTitle,
  response,
  loading,
  error,
  onSelectTitle,
  onRetry,
  onCloseMobile,
}: PageContentViewerProps) {
  if (!requestedTitle && !loading && !response && !error) {
    return (
      <section
        aria-label="页面正文预览"
        className="bg-white border border-[#E6E1D8] rounded-lg px-6 py-14 flex flex-col items-center justify-center text-center gap-3 min-h-[360px]"
      >
        <BookOpen className="w-7 h-7 text-[#A8A29E]" aria-hidden="true" />
        <div className="space-y-1 max-w-sm">
          <h3 className="font-serif text-base font-semibold text-[#1C1917]">
            选择左侧任意条目验证正文获取
          </h3>
          <p className="text-xs text-[#78716C] leading-relaxed">
            点击搜索结果后，前端将调用同源接口{' '}
            <code className="font-mono text-[#292524]">/api/wikisource/page</code>{' '}
            获取真实解析正文、目录与子章节列表。
          </p>
        </div>
      </section>
    );
  }

  if (loading) {
    return (
      <section
        aria-label="正在加载页面正文"
        className="bg-white border border-[#E6E1D8] rounded-lg p-6 space-y-5 min-h-[360px]"
      >
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            className="lg:hidden inline-flex items-center gap-1.5 text-sm text-[#1E3A5F] font-medium min-h-[44px]"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>返回结果列表</span>
          </button>
        )}
        <div className="flex items-center gap-2.5 text-sm text-[#57534E]">
          <Loader2 className="w-4 h-4 animate-spin text-[#1E3A5F]" aria-hidden="true" />
          <span>
            正在从中文维基文库获取「{requestedTitle}」正文…
          </span>
        </div>
        <div className="space-y-3 pt-2">
          <div className="h-6 w-1/2 bg-[#EFECE6] rounded" />
          <div className="h-4 w-full bg-[#F5F2EC] rounded" />
          <div className="h-4 w-11/12 bg-[#F5F2EC] rounded" />
          <div className="h-4 w-4/5 bg-[#F5F2EC] rounded" />
          <div className="h-4 w-10/12 bg-[#F5F2EC] rounded" />
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section
        aria-label="正文获取失败"
        className="bg-white border border-[#E5C5C5] rounded-lg p-6 space-y-4"
      >
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            className="lg:hidden inline-flex items-center gap-1.5 text-sm text-[#1E3A5F] font-medium min-h-[44px]"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>返回结果列表</span>
          </button>
        )}
        <div className="flex items-start gap-2.5">
          <AlertCircle className="w-5 h-5 text-[#991B1B] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1.5 min-w-0">
            <h3 className="text-sm font-semibold text-[#991B1B]">
              正文获取失败 · {error.stageLabel}
            </h3>
            <p className="text-sm text-[#292524]">{error.message}</p>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums text-[#78716C]">
              <span>页面: {requestedTitle}</span>
              <span aria-hidden="true">·</span>
              <span>代码: {error.code}</span>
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
                详情: {error.detail}
              </p>
            )}
          </div>
        </div>
        <div>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium rounded-md border border-[#DDD6CA] bg-white text-[#1C1917] hover:border-[#1E3A5F] hover:text-[#1E3A5F] transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>重新获取正文</span>
          </button>
        </div>
      </section>
    );
  }

  if (!response) return null;

  const { page, meta, clientDurationMs } = response;
  const safeHref = isSafeWikisourceUrl(page.sourceUrl)
    ? page.sourceUrl
    : undefined;
  const parentTitle = page.title.includes('/')
    ? page.title.slice(0, page.title.lastIndexOf('/'))
    : null;

  return (
    <article
      aria-label={`正文预览：${page.displayTitle}`}
      className="bg-white border border-[#E6E1D8] rounded-lg overflow-hidden"
    >
      {/* Header metadata bar */}
      <header className="px-5 sm:px-6 py-4 border-b border-[#EFECE6] bg-[#FCFBF8] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                className="lg:hidden inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F] min-h-[40px] whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>返回</span>
              </button>
            )}
            {parentTitle && (
              <button
                type="button"
                onClick={() => onSelectTitle(parentTitle)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>返回上级「{parentTitle}」</span>
              </button>
            )}
          </div>

          {safeHref && (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0"
            >
              <span>查看维基文库原页</span>
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          )}
        </div>

        <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug text-balance">
          {page.displayTitle}
        </h2>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#57534E] tabular-nums">
          <span>正文约 {page.charCount.toLocaleString('zh-CN')} 字</span>
          <span aria-hidden="true">·</span>
          <span>修订号 #{page.revId}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">端到端 {clientDurationMs} ms</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">上游 {meta.upstreamDurationMs} ms</span>
          {page.subpages.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>包含 {page.subpages.length} 个子章节</span>
            </>
          )}
        </div>

        {page.redirects.length > 0 && (
          <p className="text-xs text-[#78716C]">
            已自动重定向：{page.redirects[0].from} → {page.title}
          </p>
        )}
      </header>

      {/* Subpages / Chapters navigation (common for Chinese Wikisource multi-chapter books like 紅樓夢) */}
      {page.subpages.length > 0 && (
        <div className="px-5 sm:px-6 py-4 border-b border-[#EFECE6] bg-[#FAF8F4]/70 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#292524]">
            <List className="w-3.5 h-3.5 text-[#1E3A5F]" aria-hidden="true" />
            <span>章节与子页面目录（点击可继续通过接口加载真实正文）</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-52 overflow-y-auto pr-1">
            {page.subpages.map((sub) => (
              <button
                key={sub.title}
                type="button"
                onClick={() => onSelectTitle(sub.title)}
                className="text-left px-3 py-2 text-xs text-[#292524] bg-white border border-[#E6E1D8] rounded hover:border-[#1E3A5F] hover:text-[#1E3A5F] transition-colors truncate focus-visible:outline-2 focus-visible:outline-[#1E3A5F]"
                title={sub.title}
              >
                {sub.label || sub.title}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* In-page section TOC */}
      {page.sections.length > 0 && (
        <div className="px-5 sm:px-6 py-3.5 border-b border-[#EFECE6] space-y-1.5">
          <p className="text-xs font-medium text-[#78716C]">页内节目录</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#44403C]">
            {page.sections.map((sec, idx) => (
              <span key={`${sec.anchor}-${idx}`} className="tabular-nums">
                {sec.index ? `${sec.index} ` : ''}
                {sec.title}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Main editorial reading prose */}
      <div className="px-5 sm:px-8 py-6 sm:py-8">
        {page.isEmpty ? (
          <div className="py-8 text-center space-y-1.5">
            <p className="text-sm font-medium text-[#292524]">
              该页面暂无可提取的正文文本
            </p>
            <p className="text-xs text-[#78716C]">
              此页面可能是索引页、消歧义页或仅包含外部链接，可通过上方「查看维基文库原页」确认。
            </p>
          </div>
        ) : (
          <div className="reading-prose max-w-prose mx-auto text-[15px] sm:text-[16px] text-[#1C1917] space-y-4">
            {page.blocks.map((block, idx) => {
              if (block.type === 'heading') {
                return (
                  <h3
                    key={idx}
                    className="font-serif text-lg font-semibold text-[#1C1917] pt-3 pb-1 border-b border-[#EFECE6]"
                  >
                    {block.text}
                  </h3>
                );
              }
              if (block.type === 'quote') {
                return (
                  <blockquote
                    key={idx}
                    className="py-3 px-4 my-2 bg-[#FAF8F4] border border-[#E6E1D8] rounded text-[#44403C] whitespace-pre-line"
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
                  <p key={idx} className="pl-4 text-[#292524] whitespace-pre-line">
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

            {page.truncated && (
              <p className="text-xs font-sans text-[#78716C] pt-4 border-t border-[#EFECE6] indent-0">
                为保证第一阶段测试响应速度，当前预览已截断至前 {page.blockCount}{' '}
                段文本；完整分章导入与本地阅读将在后续阶段实现。
              </p>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
