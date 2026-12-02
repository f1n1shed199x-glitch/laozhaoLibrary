import type { ContentBlock } from '../types/wikisource';
import type { ParsedLocalImport } from './types';

export const MAX_TXT_BYTES = 20 * 1024 * 1024; // 20 MB
const FALLBACK_CHUNK_CHARS = 5500;

export type ChapterSplitMode = 'auto' | 'regex' | 'chars';

export interface ChapterSplitOptions {
  mode: ChapterSplitMode;
  customPattern?: string;
  chunkChars?: number;
}

export interface ChapterSplitPreset {
  id: string;
  label: string;
  description: string;
  pattern: string;
}

export const CHAPTER_SPLIT_PRESETS: ChapterSplitPreset[] = [
  {
    id: 'cn_classic',
    label: '中文章回（第X章 / 回 / 卷 / 节）',
    description: '适用于绝大多数中文小说与古籍',
    pattern: '^第[零一二三四五六七八九十百千万兩两〇0-9]{1,9}[章回卷节節篇集部话話](?:[\\s　:：·—\\-].{0,60})?$',
  },
  {
    id: 'cn_number',
    label: '数字序号标题（1. / 一、 / 01 ）',
    description: '适用于按数字或中文序号分节的文稿',
    pattern: '^(?:[0-9]{1,4}[\\.、\\s　]|[一二三四五六七八九十百]{1,4}[、\\.\\s　]).{0,50}$',
  },
  {
    id: 'en_chapter',
    label: '英文 Chapter / Part / Section',
    description: '适用于英文原著与译本',
    pattern: '^(?:Chapter|CHAPTER|Part|PART|Book|BOOK|Section)\\s+[0-9IVXLCDM]+(?:[\\s:.\\-—].{0,60})?$',
  },
  {
    id: 'markdown_heading',
    label: 'Markdown 标题（# / ## / ###）',
    description: '适用于 Markdown 或笔记导出文本',
    pattern: '^#{1,3}\\s+.{1,68}$',
  },
];

const CHAPTER_HEADING_PATTERNS: RegExp[] = [
  /^第[零一二三四五六七八九十百千万兩两〇0-9]{1,9}[章回卷节節篇集部话話](?:[\s　:：·—\-].{0,60})?$/,
  /^(?:序|序言|自序|前言|引言|引子|楔子|导言|導言|尾声|尾聲|后记|後記|跋|番外(?:[\s　:：].{0,40})?)$/,
  /^卷[零一二三四五六七八九十百千万〇0-9]{1,6}(?:[\s　:：·—\-].{0,50})?$/,
  /^(?:Chapter|CHAPTER|Part|PART|Section)\s+[0-9IVXLCDM]+(?:[\s:.\-—].{0,60})?$/,
];

function isChapterHeadingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 68) return false;
  // Avoid mistaking quoted dialogue or sentences ending with Chinese punctuation as headings
  if (/[。！？；，、”’]$/.test(trimmed)) return false;
  return CHAPTER_HEADING_PATTERNS.some((re) => re.test(trimmed));
}

export function decodeTxtBuffer(buffer: ArrayBuffer): { text: string; encoding: string } {
  const bytes = new Uint8Array(buffer);

  // UTF-16 LE / BE BOM detection
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
      encoding: 'UTF-16LE',
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
      encoding: 'UTF-16BE',
    };
  }

  // Try strict UTF-8 first
  try {
    const hasUtf8Bom =
      bytes.length >= 3 &&
      bytes[0] === 0xef &&
      bytes[1] === 0xbb &&
      bytes[2] === 0xbf;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      hasUtf8Bom ? bytes.subarray(3) : bytes,
    );
    return { text, encoding: hasUtf8Bom ? 'UTF-8 (BOM)' : 'UTF-8' };
  } catch {
    // Fallback to GB18030 (superset of GBK / GB2312) for Chinese TXT e-books
    try {
      const text = new TextDecoder('gb18030').decode(bytes);
      return { text, encoding: 'GB18030 / GBK' };
    } catch {
      const text = new TextDecoder('utf-8').decode(bytes);
      return { text, encoding: 'UTF-8' };
    }
  }
}

function extractTitleFromFileName(fileName: string): {
  title: string;
  author: string | null;
} {
  const base = fileName.replace(/\.txt$/i, '').trim();
  // Common Chinese TXT naming: "书名 作者：XXX" or "《书名》作者：XXX"
  const authorMatch = base.match(/^(?:《)?(.+?)(?:》)?[\s_-]+(?:作者|著)[：:]\s*(.+)$/);
  if (authorMatch) {
    return {
      title: authorMatch[1].trim(),
      author: authorMatch[2].trim(),
    };
  }
  const cleanTitle = base.replace(/^《(.+)》$/, '$1').trim();
  return { title: cleanTitle || '未命名文本', author: null };
}

function paragraphsToBlocks(paragraphs: string[]): {
  blocks: ContentBlock[];
  plainText: string;
  charCount: number;
} {
  const blocks: ContentBlock[] = paragraphs.map((p) => ({
    type: 'paragraph',
    text: p,
  }));
  const plainText = paragraphs.join('\n\n');
  const charCount = plainText.replace(/\s/g, '').length;
  return { blocks, plainText, charCount };
}

function splitParagraphsByCharCount(
  paragraphs: string[],
  targetChars: number,
  fallbackTitle: string,
): ParsedLocalImport['chapters'] {
  const safeTarget = Math.max(800, Math.min(30000, Math.round(targetChars || FALLBACK_CHUNK_CHARS)));
  const totalLen = paragraphs.reduce((acc, p) => acc + p.length, 0);

  if (totalLen <= safeTarget * 1.25) {
    const built = paragraphsToBlocks(paragraphs);
    return [
      {
        order: 1,
        title: fallbackTitle,
        ...built,
      },
    ];
  }

  const out: ParsedLocalImport['chapters'] = [];
  let chunk: string[] = [];
  let chunkLen = 0;
  let part = 1;

  for (const p of paragraphs) {
    chunk.push(p);
    chunkLen += p.length;
    if (chunkLen >= safeTarget) {
      const built = paragraphsToBlocks(chunk);
      out.push({
        order: part,
        title: `第 ${part} 部分`,
        ...built,
      });
      part += 1;
      chunk = [];
      chunkLen = 0;
    }
  }

  if (chunk.length > 0) {
    const built = paragraphsToBlocks(chunk);
    out.push({
      order: part,
      title: `第 ${part} 部分`,
      ...built,
    });
  }

  return out;
}

export function splitTextIntoChapters(
  rawText: string,
  fallbackTitle: string,
  options: ChapterSplitOptions = { mode: 'auto' },
): ParsedLocalImport['chapters'] {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const mode = options.mode || 'auto';

  if (mode === 'chars') {
    const paragraphs = lines.map((l) => l.trim()).filter(Boolean);
    if (paragraphs.length === 0) return [];
    return splitParagraphsByCharCount(
      paragraphs,
      options.chunkChars || FALLBACK_CHUNK_CHARS,
      fallbackTitle,
    );
  }

  let customRegex: RegExp | null = null;
  if (mode === 'regex') {
    const patternText = (options.customPattern || '').trim();
    if (!patternText) {
      throw new Error('请输入自定义切分正则表达式。');
    }
    try {
      customRegex = new RegExp(patternText);
    } catch (err) {
      throw new Error(
        `正则表达式语法无效：${err instanceof Error ? err.message : '请检查规则'}`,
      );
    }
  }

  const matcher = (line: string): boolean => {
    if (customRegex) {
      if (!line || line.length > 100) return false;
      return customRegex.test(line);
    }
    return isChapterHeadingLine(line);
  };

  const rawChapters: Array<{ title: string; paragraphs: string[] }> = [];
  let currentTitle: string | null = null;
  let currentParagraphs: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (matcher(line)) {
      if (currentParagraphs.length > 0) {
        rawChapters.push({
          title: currentTitle || '引子 / 卷首',
          paragraphs: currentParagraphs,
        });
      }
      currentTitle = line.replace(/^#{1,3}\s+/, '').trim();
      currentParagraphs = [];
    } else {
      currentParagraphs.push(line);
    }
  }

  if (currentParagraphs.length > 0) {
    rawChapters.push({
      title: currentTitle || fallbackTitle,
      paragraphs: currentParagraphs,
    });
  }

  if (rawChapters.length === 0) return [];

  if (mode === 'auto' && rawChapters.length === 1 && !currentTitle) {
    return splitParagraphsByCharCount(
      rawChapters[0].paragraphs,
      FALLBACK_CHUNK_CHARS,
      fallbackTitle,
    );
  }

  return rawChapters.map((ch, idx) => {
    const built = paragraphsToBlocks(ch.paragraphs);
    return {
      order: idx + 1,
      title: ch.title,
      ...built,
    };
  });
}

export async function parseLocalTxtFile(
  file: File,
  splitOptions: ChapterSplitOptions = { mode: 'auto' },
): Promise<ParsedLocalImport> {
  if (file.size === 0) {
    throw new Error('所选 TXT 文件为空，无法导入。');
  }
  if (file.size > MAX_TXT_BYTES) {
    throw new Error('TXT 文件超过 20 MB 大小限制，请拆分后再导入。');
  }

  const buffer = await file.arrayBuffer();
  const { text: rawText, encoding } = decodeTxtBuffer(buffer);
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const fromName = extractTitleFromFileName(file.name);
  let detectedAuthor = fromName.author;

  // Check opening 15 lines for an explicit "作者：..." line
  if (!detectedAuthor) {
    for (let i = 0; i < Math.min(15, lines.length); i += 1) {
      const m = lines[i].trim().match(/^作者\s*[：:]\s*(.{1,40})$/);
      if (m && m[1]) {
        detectedAuthor = m[1].trim();
        break;
      }
    }
  }

  const finalChapters = splitTextIntoChapters(rawText, fromName.title, splitOptions);

  if (finalChapters.length === 0) {
    throw new Error('未能从该 TXT 文件中提取到有效正文内容。');
  }

  const totalChars = finalChapters.reduce((sum, ch) => sum + ch.charCount, 0);
  const author = detectedAuthor || '未知作者';

  return {
    format: 'txt',
    title: fromName.title,
    author,
    authors: detectedAuthor ? [detectedAuthor] : [],
    summary: null,
    license: '用户本地导入 TXT 文件（版权归原作者或权利人所有）',
    encoding,
    chapters: finalChapters,
    totalChars,
    cover: null,
    originalFile: file,
  };
}
