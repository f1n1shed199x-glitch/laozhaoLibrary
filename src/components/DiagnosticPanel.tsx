import {
  AlertCircle,
  CheckCircle2,
  CircleDashed,
  Loader2,
  Play,
} from 'lucide-react';
import type {
  DiagnosticReport,
  DiagnosticStageState,
  StageStatus,
} from '../types/wikisource';

interface DiagnosticPanelProps {
  report: DiagnosticReport;
  keyword: string;
  isRunning: boolean;
  onKeywordChange: (value: string) => void;
  onRunTest: () => void;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return '尚未执行';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function StageStatusIndicator({ status }: { status: StageStatus }) {
  if (status === 'running') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1E3A5F]">
        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
        <span>检测中</span>
      </span>
    );
  }
  if (status === 'success') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803D]">
        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
        <span>连接正常</span>
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C]">
        <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
        <span>检测失败</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#78716C]">
      <CircleDashed className="w-3.5 h-3.5" aria-hidden="true" />
      <span>待检测</span>
    </span>
  );
}

function StageColumn({
  index,
  title,
  endpoint,
  stage,
}: {
  index: string;
  title: string;
  endpoint: string;
  stage: DiagnosticStageState;
}) {
  return (
    <div className="p-5 flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[#78716C] tabular-nums">
          {index}. {title}
        </span>
        <StageStatusIndicator status={stage.status} />
      </div>

      <p className="text-sm text-[#1C1917] font-medium leading-snug">
        {stage.summary}
      </p>

      <div className="mt-auto pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-[#78716C]">
        <span className="truncate max-w-full">{endpoint}</span>
        {stage.httpStatus !== null && (
          <>
            <span aria-hidden="true">·</span>
            <span>HTTP {stage.httpStatus}</span>
          </>
        )}
        {stage.durationMs !== null && (
          <>
            <span aria-hidden="true">·</span>
            <span>{stage.durationMs} ms</span>
          </>
        )}
      </div>

      {stage.detail && (
        <p className="text-xs text-[#57534E] leading-relaxed break-words">
          {stage.detail}
        </p>
      )}
    </div>
  );
}

export function DiagnosticPanel({
  report,
  keyword,
  isRunning,
  onKeywordChange,
  onRunTest,
}: DiagnosticPanelProps) {
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onRunTest();
  };

  const overallSuccess =
    report.pagesStage.status === 'success' &&
    report.functionsStage.status === 'success' &&
    report.wikisourceStage.status === 'success';

  return (
    <section aria-label="网络连接诊断" className="space-y-5">
      {/* Main action header */}
      <div className="bg-white border border-[#E6E1D8] rounded-lg overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[#EFECE6] flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <p className="text-xs font-medium text-[#78716C]">
              第一阶段 · Cloudflare Pages 与中文维基文库链路验证
            </p>
            <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#1C1917] text-balance">
              外部书源真实连接诊断
            </h2>
            <p className="text-sm text-[#57534E] leading-relaxed">
              依次验证当前 Pages 页面加载、同源 Pages Functions 接口响应，以及经由后端向中文维基文库官方
              MediaWiki API 发起真实搜索与正文抓取。不会伪造结果，仅在收到真实上游响应后判定通过。
            </p>
          </div>

          <form
            onSubmit={handleSubmit}
            className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0"
          >
            <label htmlFor="diag-keyword" className="sr-only">
              测试搜索关键词
            </label>
            <input
              id="diag-keyword"
              type="text"
              value={keyword}
              onChange={(e) => onKeywordChange(e.target.value)}
              placeholder="默认：红楼梦"
              maxLength={120}
              className="px-3.5 min-h-[44px] sm:min-h-[42px] w-full sm:w-44 text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white transition-colors"
            />
            <button
              type="submit"
              disabled={isRunning}
              className="inline-flex items-center justify-center gap-2 px-5 min-h-[44px] sm:min-h-[42px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
            >
              {isRunning ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Play className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{isRunning ? '正在测试连接…' : '测试维基文库连接'}</span>
            </button>
          </form>
        </div>

        {/* 3-stage verification grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#EFECE6]">
          <StageColumn
            index="01"
            title="Pages 页面访问"
            endpoint={
              typeof window !== 'undefined' ? window.location.origin : '同源站点'
            }
            stage={report.pagesStage}
          />
          <StageColumn
            index="02"
            title="Pages Functions 响应"
            endpoint="GET /api/health"
            stage={report.functionsStage}
          />
          <StageColumn
            index="03"
            title="维基文库 API 代理"
            endpoint="GET /api/wikisource/search"
            stage={report.wikisourceStage}
          />
        </div>

        {/* Compact telemetry metadata strip */}
        <div className="px-5 sm:px-6 py-3.5 bg-[#FCFBF8] border-t border-[#EFECE6] flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs text-[#57534E] tabular-nums">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              最近一次请求：
              <strong className="font-mono font-medium text-[#1C1917]">
                {formatTimestamp(report.lastRunAt)}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              总耗时：
              <strong className="font-mono font-medium text-[#1C1917]">
                {report.totalDurationMs !== null ? `${report.totalDurationMs} ms` : '—'}
              </strong>
            </span>
            {report.searchResponse && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  上游 API 耗时：
                  <strong className="font-mono font-medium text-[#1C1917]">
                    {report.searchResponse.meta.upstreamDurationMs} ms
                  </strong>
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[#78716C]">
            <span>
              运行环境：{report.runtime || '等待检测'}
            </span>
            <span aria-hidden="true">·</span>
            <span>上游固定：zh.wikisource.org</span>
          </div>
        </div>
      </div>

      {/* Explicit structured error breakdown when a stage fails */}
      {report.error && (
        <div
          role="alert"
          className="bg-white border border-[#E5C5C5] rounded-lg p-5 space-y-2.5"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-[#991B1B]">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>连接失败 · 失败阶段：{report.error.stageLabel}</span>
          </div>
          <p className="text-sm text-[#1C1917] leading-relaxed">
            {report.error.message}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-[#78716C]">
            <span>错误代码：{report.error.code}</span>
            {report.error.httpStatus !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span>接口 HTTP 状态：{report.error.httpStatus}</span>
              </>
            )}
            {report.error.upstreamStatus !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span>上游 HTTP 状态：{report.error.upstreamStatus}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>失败耗时：{report.error.clientDurationMs} ms</span>
          </div>
          {report.error.detail && (
            <p className="text-xs font-mono text-[#57534E] bg-[#FAF8F4] border border-[#EFECE6] rounded px-3 py-2 break-all">
              原始错误详情：{report.error.detail}
            </p>
          )}
          <p className="text-xs text-[#57534E] pt-0.5">
            排查建议：若在未开启代理的手机网络下出现「Pages Functions 网络连接阶段」失败，请优先核对
            Cloudflare Pages 域名在当前运营商网络的连通性；若为「接口可用性阶段」失败，请检查仓库根目录的{' '}
            <code className="font-mono">functions/</code> 目录是否已随项目一同部署。
          </p>
        </div>
      )}

      {/* Honest success confirmation banner only when real response received */}
      {overallSuccess && report.searchResponse && (
        <div className="bg-white border border-[#C6DFCD] rounded-lg px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex items-center gap-2 text-[#15803D] font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              已收到中文维基文库真实响应：「{report.searchResponse.query}」命中{' '}
              {report.searchResponse.pagination.totalHits.toLocaleString('zh-CN')} 条记录，点击下方任意结果即可继续验证正文获取。
            </span>
          </div>
          <span className="text-xs font-mono tabular-nums text-[#57534E]">
            HTTP {report.searchResponse.httpStatus} · {report.searchResponse.clientDurationMs} ms
          </span>
        </div>
      )}
    </section>
  );
}
