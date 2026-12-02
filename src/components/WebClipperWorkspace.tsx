import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  CheckCircle2,
  ExternalLink,
  GitMerge,
  Link2,
  Loader2,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import {
  DEFAULT_BOOK_CATEGORIES,
  type LocalBookRecord,
} from '../library/types';
import {
  findDuplicateBooks,
  mergeClippedMetadataIntoBook,
  saveClippedBookToShelf,
} from '../library/webClipperSaver';
import {
  extractWebBookMetadata,
  isSafeHttpsUrl,
  isSafeHttpUrl,
  WebClipperClientError,
} from '../services/webClipperClient';
import type {
  ClipperConfidence,
  ExtractedWebBook,
  WebClipperDetailedError,
  WebClipperDraft,
  WebClipperExtractResponse,
} from '../types/webClipper';

interface WebClipperWorkspaceProps {
  existingBooks: LocalBookRecord[];
  onSavedToShelf: (book: LocalBookRecord) => void;
  onOpenLocalBook: (book: LocalBookRecord) => void;
}

const SAMPLE_BOOK_URLS = [
  {
    label: 'Internet Archive（傲慢与偏见）',
    url: 'https://archive.org/details/prideprejudice00aust',
  },
  {
    label: '维基百科（Dream of the Red Chamber）',
    url: 'https://en.wikipedia.org/wiki/Dream_of_the_Red_Chamber',
  },
  {
    label: '中文维基文库（红楼梦）',
    url: 'https://zh.wikisource.org/wiki/%E7%B4%85%E6%A8%93%E5%A4%A2',
  },
  {
    label: '国家图书馆（民国《红楼梦》）',
    url: 'http://read.nlc.cn/allSearch/searchDetail?searchType=24&showType=1&indexName=data_416&fid=14jh002731',
  },
];

const CONFIDENCE_META: Record<
  ClipperConfidence,
  { label: string; toneClass: string }
> = {
  high: { label: '识别完整度高', toneClass: 'text-[#15803D]' },
  medium: { label: '识别完整度中（建议核对补充）', toneClass: 'text-[#1E3A5F]' },
  low: { label: '仅识别到基础网页信息（请手动补全）', toneClass: 'text-[#B45309]' },
};

const PROVENANCE_LABELS: Record<string, string> = {
  'json-ld': 'Schema.org JSON-LD',
  microdata: 'Microdata',
  meta: 'Open Graph / Meta',
  heuristic: 'HTML 启发式',
};

function toDraft(extracted: ExtractedWebBook): WebClipperDraft {
  return {
    title: extracted.title || '',
    author: extracted.authorDisplay || '',
    translators: extracted.translators.join('；'),
    publisher: extracted.publisher || '',
    publicationYear: extracted.publicationYear || '',
    isbn: extracted.isbn || '',
    language: extracted.language || '',
    holdings: extracted.holdings || '',
    category: '未分类',
    description: extracted.description || '',
    sourceName: extracted.sourceName || extracted.sourceDomain,
    sourceUrl: extracted.sourceUrl,
    accessNote: extracted.accessNote,
  };
}

function toClipperError(err: unknown): WebClipperDetailedError {
  if (err instanceof WebClipperClientError) {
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

export function WebClipperWorkspace({
  existingBooks,
  onSavedToShelf,
  onOpenLocalBook,
}: WebClipperWorkspaceProps) {
  const [urlInput, setUrlInput] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] =
    useState<WebClipperDetailedError | null>(null);
  const [extractResponse, setExtractResponse] =
    useState<WebClipperExtractResponse | null>(null);

  const [draft, setDraft] = useState<WebClipperDraft | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);

  const [saving, setSaving] = useState(false);
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedBook, setSavedBook] = useState<LocalBookRecord | null>(null);
  const [savedActionLabel, setSavedActionLabel] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const executeExtract = useCallback(async (rawUrl: string) => {
    const cleanUrl = rawUrl.trim();
    if (!cleanUrl) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setExtracting(true);
    setExtractError(null);
    setSaveError(null);
    setSavedBook(null);
    setSavedActionLabel(null);
    setCoverFailed(false);

    try {
      const res = await extractWebBookMetadata(cleanUrl, controller.signal);
      if (controller.signal.aborted) return;
      setExtractResponse(res);
      setDraft(toDraft(res.extracted));
    } catch (err) {
      if (controller.signal.aborted) return;
      setExtractResponse(null);
      setDraft(null);
      setExtractError(toClipperError(err));
    } finally {
      if (!controller.signal.aborted) {
        setExtracting(false);
      }
    }
  }, []);

  const handleSubmitUrl = (e: React.FormEvent) => {
    e.preventDefault();
    void executeExtract(urlInput);
  };

  const duplicates = useMemo(() => {
    if (!draft) return [];
    return findDuplicateBooks(draft, existingBooks);
  }, [draft, existingBooks]);

  const handleSaveNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    setSaveError(null);
    try {
      const created = await saveClippedBookToShelf(draft);
      setSavedBook(created);
      setSavedActionLabel('已作为新书目保存到本地 IndexedDB 书架。');
      onSavedToShelf(created);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : '保存采集书目到本地书架失败。',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleMergeExisting = async (targetBook: LocalBookRecord) => {
    if (!draft) return;
    setMergingId(targetBook.id);
    setSaveError(null);
    try {
      const updated = await mergeClippedMetadataIntoBook(targetBook, draft);
      setSavedBook(updated);
      setSavedActionLabel(`已将缺失书目信息补充合并到《${updated.title}》。`);
      onSavedToShelf(updated);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : '合并书目元数据失败。',
      );
    } finally {
      setMergingId(null);
    }
  };

  const extracted = extractResponse?.extracted || null;
  const safeCoverUrl =
    !coverFailed && extracted?.coverUrl && isSafeHttpsUrl(extracted.coverUrl)
      ? extracted.coverUrl
      : null;

  return (
    <div className="space-y-6">
      {/* URL Input & Plain 3-Step Guide */}
      <section
        aria-label="通用网页书目采集输入"
        className="bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
              <Link2 className="w-4 h-4 text-[#1E3A5F] shrink-0" aria-hidden="true" />
              <span>网页书目采集（把任意图书介绍网页变成书架卡片）</span>
            </div>
            <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed max-w-3xl">
              你在别的网站看到一本想看或想收藏的书，不想手动打字记书名、作者、出版社和 ISBN？直接复制那个网页的网址贴到这里，系统会自动把书目信息整理好存进你的本地书架。
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-[#57534E] shrink-0">
            <ShieldCheck className="w-3.5 h-3.5 text-[#1E3A5F]" aria-hidden="true" />
            <span>仅读取公开网页文字 · 不下载文件</span>
          </span>
        </div>

        {/* Crystal-clear 3-step usage guide */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 py-3 border-y border-[#EFECE6] text-xs leading-relaxed">
          <div className="space-y-1">
            <p className="font-semibold text-[#1C1917]">第 1 步 · 复制图书网页链接</p>
            <p className="text-[#57534E]">
              打开任意图书介绍页（如维基百科、国家图书馆详情页、出版社官网或读书网站），复制浏览器地址栏里 <span className="font-mono">https://</span> 开头的网址。
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-semibold text-[#1C1917]">第 2 步 · 粘贴并自动提取</p>
            <p className="text-[#57534E]">
              把链接粘贴到下方输入框，点「提取书目信息」（不确定怎么贴的话，可以直接点下方示例链接体验效果）。
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-semibold text-[#1C1917]">第 3 步 · 核对后存入书架</p>
            <p className="text-[#57534E]">
              检查或微调书名、作者、分类后点击保存；如果书架里已有这本书，系统还会自动提醒你一键合并补充资料。
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmitUrl} className="flex flex-col sm:flex-row gap-2.5">
          <label htmlFor="clipper-url-input" className="sr-only">
            粘贴公开图书网页地址（https:// 或 http://）
          </label>
          <div className="relative flex-1">
            <Link2
              className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="clipper-url-input"
              type="url"
              required
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="把图书网页地址粘贴到这里，例如 https://zh.wikisource.org/wiki/紅樓夢"
              maxLength={2048}
              className="w-full pl-10 pr-4 min-h-[44px] text-sm font-mono bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:font-sans placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={extracting}
            className="px-6 min-h-[44px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {extracting ? '正在提取…' : '提取书目信息'}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C]">
          <span>点下方任意示例一键体验：</span>
          {SAMPLE_BOOK_URLS.map((sample) => (
            <button
              key={sample.url}
              type="button"
              onClick={() => {
                setUrlInput(sample.url);
                void executeExtract(sample.url);
              }}
              className="px-2.5 py-1 text-xs font-medium text-[#44403C] bg-[#F5F2EB] hover:bg-[#EAE5DA] hover:text-[#1C1917] rounded transition-colors whitespace-nowrap"
            >
              {sample.label}
            </button>
          ))}
        </div>
      </section>

      {/* Extraction Loading State */}
      {extracting && (
        <section className="bg-white border border-[#E6E1D8] rounded-lg p-10 flex items-center justify-center gap-2.5 text-sm text-[#57534E]">
          <Loader2
            className="w-4 h-4 animate-spin text-[#1E3A5F]"
            aria-hidden="true"
          />
          <span>正在通过受控安全网关读取网页并执行多层书目结构解析…</span>
        </section>
      )}

      {/* Extraction Error State */}
      {extractError && !extracting && (
        <section
          role="alert"
          className="bg-white border border-[#E5C5C5] rounded-lg p-5 space-y-3"
        >
          <div className="flex items-start gap-2.5 text-[#991B1B]">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1 text-xs sm:text-sm">
              <p className="font-semibold">{extractError.stageLabel}</p>
              <p>{extractError.message}</p>
            </div>
          </div>
          <div className="pt-2 border-t border-[#F3E2E2] text-xs font-mono text-[#78716C] flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
            <span>错误码：{extractError.code}</span>
            {extractError.httpStatus && <span>HTTP {extractError.httpStatus}</span>}
            {extractError.upstreamStatus && (
              <span>上游状态 {extractError.upstreamStatus}</span>
            )}
            <span>耗时 {extractError.clientDurationMs} ms</span>
          </div>
        </section>
      )}

      {/* Extracted Preview, Duplicate Detection & Editable Confirmation Form */}
      {extracted && draft && !extracting && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Summary & Extraction Telemetry */}
          <aside className="lg:col-span-4 space-y-4">
            <section className="bg-white border border-[#E6E1D8] rounded-lg p-5 space-y-4">
              <div className="space-y-1">
                <p className="text-xs text-[#78716C]">提取结果摘要</p>
                <p
                  className={`text-sm font-semibold ${CONFIDENCE_META[extracted.confidence].toneClass}`}
                >
                  {CONFIDENCE_META[extracted.confidence].label}
                </p>
              </div>

              {safeCoverUrl && (
                <div className="max-w-[160px] mx-auto aspect-[3/4] overflow-hidden rounded-md border border-[#E2DCD2] bg-[#F5F2EB]">
                  <img
                    src={safeCoverUrl}
                    alt={`《${draft.title || extracted.title}》网页预览封面`}
                    referrerPolicy="no-referrer"
                    onError={() => setCoverFailed(true)}
                    className="h-full w-full object-cover"
                  />
                </div>
              )}

              <dl className="space-y-2 pt-3 border-t border-[#EFECE6] text-xs tabular-nums">
                <div className="flex justify-between gap-2">
                  <dt className="text-[#78716C]">来源站点</dt>
                  <dd className="text-[#1C1917] font-medium truncate max-w-[65%]">
                    {extracted.sourceName}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#78716C]">解析域名</dt>
                  <dd className="font-mono text-[#44403C] truncate max-w-[65%]">
                    {extracted.sourceDomain}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#78716C]">抓取耗时</dt>
                  <dd className="font-mono text-[#44403C]">
                    {extractResponse?.meta.upstreamDurationMs} ms ·{' '}
                    {((extractResponse?.meta.responseBytes || 0) / 1024).toFixed(1)} KB
                  </dd>
                </div>
                <div className="space-y-1 pt-2 border-t border-[#EFECE6]">
                  <dt className="text-[#78716C]">命中的解析层级</dt>
                  <dd className="text-[#1C1917] leading-relaxed">
                    {extracted.layersUsed.join(' · ')}
                  </dd>
                </div>
                {Object.keys(extracted.provenance).length > 0 && (
                  <div className="space-y-1 pt-2 border-t border-[#EFECE6]">
                    <dt className="text-[#78716C]">字段来源追踪</dt>
                    <dd className="text-[11px] text-[#57534E] space-y-0.5">
                      {Object.entries(extracted.provenance).map(([field, layer]) => (
                        <div key={field} className="flex justify-between gap-2">
                          <span className="font-mono">{field}</span>
                          <span>{PROVENANCE_LABELS[layer] || layer}</span>
                        </div>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>

              {isSafeHttpUrl(extracted.sourceUrl) && (
                <div className="pt-2 border-t border-[#EFECE6]">
                  <a
                    href={extracted.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1E3A5F] hover:underline break-all"
                  >
                    <span>查看采集源网页</span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  </a>
                </div>
              )}
            </section>

            {/* Duplicate Detection Panel */}
            {duplicates.length > 0 && (
              <section
                aria-label="书架重复书目检测"
                className="bg-white border border-[#E6D5B8] rounded-lg p-5 space-y-3"
              >
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-[#92400E]">
                    检测到书架中已有相似书目（{duplicates.length}）
                  </h3>
                  <p className="text-xs text-[#57534E] leading-relaxed">
                    你可以直接将本次采集到的出版信息、ISBN 或简介合并补充到已有书籍中（不覆盖现有本地章节），或继续保存为独立条目。
                  </p>
                </div>
                <ul className="divide-y divide-[#EFECE6]">
                  {duplicates.map(({ book, reasonLabel }) => (
                    <li key={book.id} className="py-2.5 space-y-2">
                      <div className="space-y-0.5">
                        <p className="font-serif text-sm font-semibold text-[#1C1917]">
                          {book.title}
                        </p>
                        <p className="text-xs text-[#78716C]">
                          {book.author} · {book.sourceName} ·{' '}
                          <span className="text-[#B45309] font-medium">
                            {reasonLabel}
                          </span>
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={mergingId === book.id}
                          onClick={() => void handleMergeExisting(book)}
                          className="inline-flex items-center gap-1 px-3 min-h-[34px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded whitespace-nowrap"
                        >
                          <GitMerge className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            {mergingId === book.id
                              ? '合并中…'
                              : '合并补充元数据'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenLocalBook(book)}
                          className="px-3 min-h-[34px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded whitespace-nowrap"
                        >
                          查看原书
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </aside>

          {/* Right Editable Confirmation Form */}
          <section className="lg:col-span-8 bg-white border border-[#E6E1D8] rounded-lg p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#EFECE6]">
              <div>
                <h2 className="font-serif text-lg font-semibold text-[#1C1917]">
                  核对与编辑书目元数据
                </h2>
                <p className="text-xs text-[#78716C]">
                  未从网页提取到的字段默认留空（绝不虚构），确认无误后可一键加入个人本地书架。
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (extracted) setDraft(toDraft(extracted));
                }}
                className="inline-flex items-center gap-1 text-xs text-[#57534E] hover:text-[#1C1917] whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>还原提取值</span>
              </button>
            </div>

            {savedBook && savedActionLabel && (
              <div className="bg-[#FAF8F4] border border-[#C6DFCD] rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs sm:text-sm text-[#15803D]">
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{savedActionLabel}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenLocalBook(savedBook)}
                  className="px-3.5 min-h-[36px] text-xs font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] rounded-md whitespace-nowrap"
                >
                  前往书架查看
                </button>
              </div>
            )}

            {saveError && (
              <div
                role="alert"
                className="bg-[#FEF2F2] border border-[#E5C5C5] rounded-md px-4 py-3 text-xs text-[#991B1B]"
              >
                {saveError}
              </div>
            )}

            <form onSubmit={(e) => void handleSaveNew(e)} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2 space-y-1">
                  <label
                    htmlFor="clip-title"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    书名 *
                  </label>
                  <input
                    id="clip-title"
                    type="text"
                    required
                    value={draft.title}
                    onChange={(e) =>
                      setDraft({ ...draft, title: e.target.value })
                    }
                    className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="clip-author"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    作者 / 责任者
                  </label>
                  <input
                    id="clip-author"
                    type="text"
                    value={draft.author}
                    onChange={(e) =>
                      setDraft({ ...draft, author: e.target.value })
                    }
                    placeholder="多位作者可用分号分隔"
                    className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="clip-translators"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    译者
                  </label>
                  <input
                    id="clip-translators"
                    type="text"
                    value={draft.translators}
                    onChange={(e) =>
                      setDraft({ ...draft, translators: e.target.value })
                    }
                    placeholder="选填"
                    className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="clip-publisher"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    出版社 / 出版者
                  </label>
                  <input
                    id="clip-publisher"
                    type="text"
                    value={draft.publisher}
                    onChange={(e) =>
                      setDraft({ ...draft, publisher: e.target.value })
                    }
                    className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="clip-year"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    出版时间 / 年份
                  </label>
                  <input
                    id="clip-year"
                    type="text"
                    value={draft.publicationYear}
                    onChange={(e) =>
                      setDraft({ ...draft, publicationYear: e.target.value })
                    }
                    className="w-full px-3 min-h-[40px] text-sm font-mono bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="clip-isbn"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    ISBN
                  </label>
                  <input
                    id="clip-isbn"
                    type="text"
                    value={draft.isbn}
                    onChange={(e) =>
                      setDraft({ ...draft, isbn: e.target.value })
                    }
                    className="w-full px-3 min-h-[40px] text-sm font-mono bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="clip-category"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    书架分类
                  </label>
                  <input
                    id="clip-category"
                    list="clipper-category-presets"
                    type="text"
                    value={draft.category}
                    onChange={(e) =>
                      setDraft({ ...draft, category: e.target.value })
                    }
                    className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                  <datalist id="clipper-category-presets">
                    {DEFAULT_BOOK_CATEGORIES.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="clip-language"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    语种
                  </label>
                  <input
                    id="clip-language"
                    type="text"
                    value={draft.language}
                    onChange={(e) =>
                      setDraft({ ...draft, language: e.target.value })
                    }
                    placeholder="如 zh-CN / en"
                    className="w-full px-3 min-h-[40px] text-sm font-mono bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="clip-holdings"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    馆藏 / 索书号（选填）
                  </label>
                  <input
                    id="clip-holdings"
                    type="text"
                    value={draft.holdings}
                    onChange={(e) =>
                      setDraft({ ...draft, holdings: e.target.value })
                    }
                    className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="sm:col-span-2 space-y-1">
                  <label
                    htmlFor="clip-description"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    简介 / 提要
                  </label>
                  <textarea
                    id="clip-description"
                    rows={4}
                    value={draft.description}
                    onChange={(e) =>
                      setDraft({ ...draft, description: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] leading-relaxed focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>

                <div className="sm:col-span-2 space-y-1">
                  <label
                    htmlFor="clip-source-name"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    来源站点名称
                  </label>
                  <input
                    id="clip-source-name"
                    type="text"
                    value={draft.sourceName}
                    onChange={(e) =>
                      setDraft({ ...draft, sourceName: e.target.value })
                    }
                    className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-[#EFECE6] flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#78716C]">
                  书目信息仅保存于当前浏览器 IndexedDB，不上传云端。
                </p>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-5 min-h-[42px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                >
                  <BookMarked className="w-4 h-4" aria-hidden="true" />
                  <span>{saving ? '保存中…' : '确认保存到本地书架'}</span>
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
