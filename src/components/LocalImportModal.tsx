import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileUp,
  ImagePlus,
  Loader2,
  X,
} from 'lucide-react';
import { validateRasterCoverBlob } from '../library/coverUtils';
import { parseLocalEpubFile } from '../library/epubParser';
import { parseLocalTxtFile } from '../library/txtParser';
import {
  DEFAULT_BOOK_CATEGORIES,
  type LocalBookRecord,
  type LocalChapterRecord,
  type ParsedLocalImport,
} from '../library/types';
import {
  generateLocalBookId,
  makeChapterRecordId,
  saveBookPackage,
} from '../storage/libraryDb';
import { BookCoverArt } from './BookCoverArt';

interface LocalImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (book: LocalBookRecord) => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function LocalImportModal({
  open,
  onClose,
  onImported,
}: LocalImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [parsed, setParsed] = useState<ParsedLocalImport | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [category, setCategory] = useState<string>(DEFAULT_BOOK_CATEGORIES[0]);
  const [customCategory, setCustomCategory] = useState('');
  const [license, setLicense] = useState('');
  const [coverData, setCoverData] = useState<{
    blob: Blob;
    mimeType: string;
  } | null>(null);

  useEffect(() => {
    if (!open) {
      setIsDragging(false);
      setParsing(false);
      setSaving(false);
      setErrorMsg(null);
      setParsed(null);
      setTitle('');
      setAuthor('');
      setCategory(DEFAULT_BOOK_CATEGORIES[0]);
      setCustomCategory('');
      setLicense('');
      setCoverData(null);
    }
  }, [open]);

  const handleFile = useCallback(async (file: File) => {
    const lowerName = file.name.toLowerCase();
    const isEpub =
      lowerName.endsWith('.epub') || file.type === 'application/epub+zip';
    const isTxt = lowerName.endsWith('.txt') || file.type === 'text/plain';

    if (!isEpub && !isTxt) {
      setErrorMsg('当前阶段仅支持导入 .epub 或 .txt 格式的电子书文件。');
      return;
    }

    setParsing(true);
    setErrorMsg(null);
    setParsed(null);

    try {
      const result = isEpub
        ? await parseLocalEpubFile(file)
        : await parseLocalTxtFile(file);
      setParsed(result);
      setTitle(result.title);
      setAuthor(result.author);
      setLicense(result.license);
      setCoverData(result.cover);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '解析文件时发生未知错误。',
      );
    } finally {
      setParsing(false);
    }
  }, []);

  const handleCoverFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const validated = await validateRasterCoverBlob(file, file.type);
    if (!validated.ok) {
      setErrorMsg(validated.reason);
      return;
    }
    setErrorMsg(null);
    setCoverData({ blob: validated.blob, mimeType: validated.mimeType });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed) return;

    const finalTitle = title.trim();
    if (!finalTitle) {
      setErrorMsg('书名不能为空。');
      return;
    }

    const finalAuthor = author.trim() || '未知作者';
    const finalCategory = customCategory.trim() || category || '未分类';
    const now = new Date().toISOString();
    const bookId = generateLocalBookId(parsed.format);

    setSaving(true);
    setErrorMsg(null);

    try {
      const chapters: LocalChapterRecord[] = parsed.chapters.map((ch) => ({
        id: makeChapterRecordId(bookId, ch.order),
        bookId,
        order: ch.order,
        title: ch.title,
        pageTitle: null,
        sourceUrl: null,
        loaded: true,
        charCount: ch.charCount,
        blockCount: ch.blocks.length,
        blocks: ch.blocks,
        plainText: ch.plainText,
        updatedAt: now,
      }));

      const bookRecord: LocalBookRecord = {
        id: bookId,
        title: finalTitle,
        author: finalAuthor,
        authors: finalAuthor
          .split(/[、,，/]/)
          .map((s) => s.trim())
          .filter(Boolean),
        category: finalCategory,
        format: parsed.format,
        sourceKind: 'local-upload',
        sourceName:
          parsed.format === 'epub' ? '本地上传 EPUB' : '本地上传 TXT',
        sourceUrl: null,
        sourceBookId: null,
        revisionId: null,
        revisionTimestamp: null,
        license: license.trim() || parsed.license,
        dynasty: null,
        summary: parsed.summary,
        chapterCount: chapters.length,
        loadedChapterCount: chapters.length,
        totalChars: parsed.totalChars,
        hasCover: Boolean(coverData),
        hasOriginalFile: true,
        originalFileName: parsed.originalFile.name,
        originalFileSize: parsed.originalFile.size,
        importedAt: now,
        updatedAt: now,
      };

      const saved = await saveBookPackage({
        book: bookRecord,
        chapters,
        cover: coverData,
        originalFile: {
          fileName: parsed.originalFile.name,
          mimeType:
            parsed.originalFile.type ||
            (parsed.format === 'epub' ? 'application/epub+zip' : 'text/plain'),
          blob: parsed.originalFile,
        },
      });

      onImported(saved);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `写入本地数据库失败：${err.message}`
          : '写入本地 IndexedDB 失败。',
      );
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导入本地 EPUB 或 TXT 电子书"
      className="fixed inset-0 z-50 bg-[#1C1917]/45 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="bg-white border border-[#E6E1D8] rounded-t-xl sm:rounded-lg w-full max-w-2xl max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 z-10 bg-white border-b border-[#EFECE6] px-5 sm:px-6 py-4 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-serif text-lg font-semibold text-[#1C1917]">
              导入本地电子书（EPUB / TXT）
            </h2>
            <p className="text-xs text-[#78716C]">
              文件仅在浏览器本地解析并保存至 IndexedDB，不会上传到任何服务器。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭导入窗口"
            className="p-2 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-md text-[#57534E] hover:text-[#1C1917] hover:bg-[#F5F2EB] transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-5">
          {errorMsg && (
            <div
              role="alert"
              className="p-3.5 bg-[#FEF2F2] border border-[#E5C5C5] rounded-md flex items-start gap-2 text-xs sm:text-sm text-[#991B1B]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* File drop zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) void handleFile(dropped);
            }}
            className={`border border-dashed rounded-lg p-6 text-center transition-colors ${
              isDragging
                ? 'border-[#1E3A5F] bg-[#F3F6FA]'
                : 'border-[#D6CFC3] bg-[#FAF8F4]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".epub,.txt,application/epub+zip,text/plain"
              onChange={(e) => {
                const picked = e.target.files?.[0];
                e.target.value = '';
                if (picked) void handleFile(picked);
              }}
              className="sr-only"
            />

            {parsing ? (
              <div className="py-4 flex flex-col items-center gap-2 text-sm text-[#57534E]">
                <Loader2 className="w-5 h-5 animate-spin text-[#1E3A5F]" aria-hidden="true" />
                <span>正在本地解析电子书章节与元数据…</span>
              </div>
            ) : (
              <div className="space-y-3">
                <FileUp className="w-6 h-6 mx-auto text-[#78716C]" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-[#1C1917]">
                    {parsed
                      ? `已解析：${parsed.originalFile.name}（${formatFileSize(parsed.originalFile.size)}）`
                      : '拖拽 EPUB 或 TXT 文件到此处，或点击下方按钮选择文件'}
                  </p>
                  <p className="text-xs text-[#78716C]">
                    支持标准无加密 EPUB（自动提取封面与目录，并保留原始 EPUB 文件）及 UTF-8 / GBK 编码 TXT（自动分章）。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-medium text-[#1C1917] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded-md transition-colors whitespace-nowrap"
                >
                  <span>{parsed ? '重新选择文件' : '选择本地 EPUB / TXT 文件'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Parsed preview & metadata edit form */}
          {parsed && (
            <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
              <div className="flex items-center gap-2 text-xs text-[#15803D] font-medium tabular-nums">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  解析成功 · {parsed.format.toUpperCase()}
                  {parsed.encoding ? ` (${parsed.encoding})` : ''} · 共{' '}
                  {parsed.chapters.length} 章 · 约{' '}
                  {parsed.totalChars.toLocaleString('zh-CN')} 字
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-start">
                {/* Cover preview + replace */}
                <div className="sm:col-span-4 space-y-2">
                  <BookCoverArt
                    bookId="preview-import"
                    title={title || parsed.title}
                    author={author || parsed.author}
                    format={parsed.format}
                    category={customCategory.trim() || category}
                    hasCover={Boolean(coverData)}
                    previewBlob={coverData?.blob ?? null}
                  />
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    onChange={(e) => void handleCoverFileChange(e)}
                    className="sr-only"
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => coverInputRef.current?.click()}
                      className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 min-h-[36px] text-xs font-medium text-[#292524] bg-white border border-[#DDD6CA] hover:border-[#1E3A5F] hover:text-[#1E3A5F] rounded transition-colors whitespace-nowrap"
                    >
                      <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{coverData ? '更换封面' : '添加封面'}</span>
                    </button>
                    {coverData && (
                      <button
                        type="button"
                        onClick={() => setCoverData(null)}
                        className="px-2.5 min-h-[36px] text-xs text-[#78716C] hover:text-[#991B1B] border border-[#DDD6CA] rounded"
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>

                {/* Metadata inputs */}
                <div className="sm:col-span-8 space-y-3.5">
                  <div className="space-y-1">
                    <label
                      htmlFor="import-book-title"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      书名
                    </label>
                    <input
                      id="import-book-title"
                      type="text"
                      required
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="import-book-author"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      作者
                    </label>
                    <input
                      id="import-book-author"
                      type="text"
                      value={author}
                      onChange={(e) => setAuthor(e.target.value)}
                      className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label
                        htmlFor="import-book-category"
                        className="block text-xs font-medium text-[#44403C]"
                      >
                        书架分类
                      </label>
                      <select
                        id="import-book-category"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                      >
                        {DEFAULT_BOOK_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="import-book-custom-cat"
                        className="block text-xs font-medium text-[#44403C]"
                      >
                        或自定义分类（选填）
                      </label>
                      <input
                        id="import-book-custom-cat"
                        type="text"
                        value={customCategory}
                        onChange={(e) => setCustomCategory(e.target.value)}
                        placeholder="如：笔记、散文"
                        maxLength={24}
                        className="w-full px-3 min-h-[40px] text-sm bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="import-book-license"
                      className="block text-xs font-medium text-[#44403C]"
                    >
                      来源与版权说明
                    </label>
                    <input
                      id="import-book-license"
                      type="text"
                      value={license}
                      onChange={(e) => setLicense(e.target.value)}
                      className="w-full px-3 min-h-[40px] text-xs bg-[#FAF8F4] border border-[#DDD6CA] rounded-md text-[#44403C] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Sample chapters preview */}
              <div className="border-t border-[#EFECE6] pt-4 space-y-2">
                <p className="text-xs font-medium text-[#57534E]">
                  已识别章节预览（前 {Math.min(5, parsed.chapters.length)} /{' '}
                  {parsed.chapters.length} 章）
                </p>
                <ul className="divide-y divide-[#EFECE6] border border-[#EFECE6] rounded-md text-xs">
                  {parsed.chapters.slice(0, 5).map((ch) => (
                    <li
                      key={ch.order}
                      className="px-3 py-2 flex items-center justify-between gap-2 tabular-nums"
                    >
                      <span className="text-[#1C1917] truncate">
                        <span className="font-mono text-[#78716C] mr-1.5">
                          {String(ch.order).padStart(2, '0')}.
                        </span>
                        {ch.title}
                      </span>
                      <span className="text-[#78716C] shrink-0">
                        {ch.charCount.toLocaleString('zh-CN')} 字
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#EFECE6]">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 min-h-[42px] text-sm font-medium text-[#57534E] hover:text-[#1C1917] rounded-md"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-5 min-h-[42px] text-sm font-medium text-white bg-[#1E3A5F] hover:bg-[#162C49] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
                >
                  {saving && (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  )}
                  <span>{saving ? '正在写入 IndexedDB…' : '保存到本地书架'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
