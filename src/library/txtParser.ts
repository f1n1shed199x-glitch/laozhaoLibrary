import type { ContentBlock } from '../types/wikisource';
import type { ParsedLocalImport } from './types';

export const MAX_TXT_BYTES = 20 * 1024 * 1024; // 20 MB
const FALLBACK_CHUNK_CHARS = 5500;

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

function decodeTxtBuffer(buffer: ArrayBuffer): { text: string; encoding: string } {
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

export async function parseLocalTxtFile(file: File): Promise<ParsedLocalImport> {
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

  // Split by detected chapter headings
  const rawChapters: Array<{ title: string; paragraphs: string[] }> = [];
  let currentTitle: string | null = null;
  let currentParagraphs: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (isChapterHeadingLine(line)) {
      if (currentParagraphs.length > 0) {
        rawChapters.push({
          title: currentTitle || '引子 / 卷首',
          paragraphs: currentParagraphs,
        });
      }
      currentTitle = line;
      currentParagraphs = [];
    } else {
      currentParagraphs.push(line);
    }
  }

  if (currentParagraphs.length > 0) {
    rawChapters.push({
      title: currentTitle || fromName.title,
      paragraphs: currentParagraphs,
    });
  }

  // If no headings were detected and text is long, split cleanly into readable parts
  const finalChapters: ParsedLocalImport['chapters'] = [];
  if (rawChapters.length === 1 && !currentTitle) {
    const allParas = rawChapters[0].paragraphs;
    const totalLen = allParas.reduce((acc, p) => acc + p.length, 0);

    if (totalLen > FALLBACK_CHUNK_CHARS * 1.5) {
      let chunk: string[] = [];
      let chunkLen = 0;
      let part = 1;

      for (const p of allParas) {
        chunk.push(p);
        chunkLen += p.length;
        if (chunkLen >= FALLBACK_CHUNK_CHARS) {
          const built = paragraphsToBlocks(chunk);
          finalChapters.push({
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
        finalChapters.push({
          order: part,
          title: `第 ${part} 部分`,
          ...built,
        });
      }
    } else {
      const built = paragraphsToBlocks(allParas);
      finalChapters.push({
        order: 1,
        title: fromName.title,
        ...built,
      });
    }
  } else {
    rawChapters.forEach((ch, idx) => {
      const built = paragraphsToBlocks(ch.paragraphs);
      finalChapters.push({
        order: idx + 1,
        title: ch.title,
        ...built,
      });
    });
  }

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
