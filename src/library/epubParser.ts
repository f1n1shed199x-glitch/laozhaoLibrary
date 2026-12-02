import JSZip from 'jszip';
import type { ContentBlock } from '../types/wikisource';
import { inferRasterMimeFromPath, validateRasterCoverBlob } from './coverUtils';
import type { ParsedLocalImport } from './types';

export const MAX_EPUB_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_ZIP_ENTRIES = 3000;
const MAX_TOTAL_TEXT_CHARS = 12_000_000;

/**
 * Safely resolve a relative path inside an EPUB ZIP archive without escaping root.
 */
function resolveArchivePath(baseDir: string, relativeHref: string): string {
  const cleanHref = relativeHref.split('#')[0].split('?')[0];
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    decoded = cleanHref;
  }

  const joined = decoded.startsWith('/')
    ? decoded.slice(1)
    : baseDir
      ? `${baseDir}/${decoded}`
      : decoded;

  const segments = joined.split('/');
  const resolved: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  return resolved.join('/');
}

function getDirName(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

function findZipEntryCaseInsensitive(
  zip: JSZip,
  targetPath: string,
): JSZip.JSZipObject | null {
  const exact = zip.file(targetPath);
  if (exact) return exact;
  const lowerTarget = targetPath.toLowerCase();
  for (const name of Object.keys(zip.files)) {
    if (name.toLowerCase() === lowerTarget) {
      return zip.files[name];
    }
  }
  return null;
}

/**
 * Extract safe structured text blocks from an EPUB XHTML/HTML chapter string
 * using an inert detached DOMParser document (scripts never execute).
 */
function extractBlocksFromXhtml(xhtmlText: string): {
  detectedHeading: string | null;
  blocks: ContentBlock[];
  plainText: string;
  charCount: number;
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xhtmlText, 'text/html');

  // Remove executable, style, and hidden navigation elements
  doc
    .querySelectorAll('script, style, noscript, iframe, object, embed, svg')
    .forEach((el) => el.remove());

  const titleEl = doc.querySelector('title');
  const docTitle = titleEl?.textContent?.replace(/\s+/g, ' ').trim() || null;

  const body = doc.body || doc.documentElement;
  if (!body) {
    return { detectedHeading: docTitle, blocks: [], plainText: '', charCount: 0 };
  }

  const blocks: ContentBlock[] = [];
  let firstHeading: string | null = null;

  const selector = 'h1, h2, h3, h4, h5, h6, p, blockquote, li, pre';
  const elements = Array.from(body.querySelectorAll(selector));

  for (const el of elements) {
    // Skip nested block elements already captured by an ancestor blockquote/li
    if (
      el.parentElement &&
      el.parentElement.closest('blockquote, li, pre') &&
      el.tagName !== 'BLOCKQUOTE' &&
      el.tagName !== 'LI' &&
      el.tagName !== 'PRE'
    ) {
      continue;
    }

    const rawText = (el.textContent || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (!rawText) continue;

    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      const compact = rawText.replace(/\s+/g, ' ').trim();
      if (!firstHeading) firstHeading = compact;
      blocks.push({
        type: 'heading',
        level: Number.parseInt(tag.slice(1), 10) || 2,
        text: compact,
      });
    } else if (tag === 'blockquote') {
      blocks.push({ type: 'quote', text: rawText });
    } else if (tag === 'pre') {
      blocks.push({ type: 'verse', text: rawText });
    } else if (tag === 'li') {
      blocks.push({ type: 'list-item', text: rawText.replace(/\s+/g, ' ').trim() });
    } else {
      blocks.push({ type: 'paragraph', text: rawText });
    }
  }

  // Fallback for div-only EPUB chapters without <p> tags
  if (blocks.length === 0) {
    const fallbackLines = (body.textContent || '')
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line.length > 0);
    for (const line of fallbackLines) {
      blocks.push({ type: 'paragraph', text: line });
    }
  }

  const plainText = blocks.map((b) => b.text).join('\n\n');
  const charCount = plainText.replace(/\s/g, '').length;

  return {
    detectedHeading: firstHeading || docTitle,
    blocks,
    plainText,
    charCount,
  };
}

/**
 * Parse EPUB 3 nav.xhtml or EPUB 2 toc.ncx into a map of archivePath -> TOC label.
 */
async function parseTocTitleMap(
  zip: JSZip,
  opfDir: string,
  manifestById: Map<string, { href: string; mediaType: string; properties: string }>,
  spineTocId: string | null,
): Promise<Map<string, string>> {
  const tocMap = new Map<string, string>();
  const parser = new DOMParser();

  // 1. Try EPUB 3 navigation document (properties contains "nav")
  for (const item of manifestById.values()) {
    if (item.properties.split(/\s+/).includes('nav')) {
      const navPath = resolveArchivePath(opfDir, item.href);
      const navEntry = findZipEntryCaseInsensitive(zip, navPath);
      if (navEntry) {
        const navText = await navEntry.async('string');
        const navDoc = parser.parseFromString(navText, 'text/html');
        const navDir = getDirName(navPath);
        const tocNav =
          navDoc.querySelector('nav[epub\\:type="toc"], nav[role="doc-toc"], nav') ||
          navDoc;
        const anchors = Array.from(tocNav.querySelectorAll('a[href]'));
        for (const a of anchors) {
          const href = a.getAttribute('href') || '';
          const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
          if (!href || !label) continue;
          const target = resolveArchivePath(navDir, href);
          if (!tocMap.has(target)) {
            tocMap.set(target, label);
          }
        }
      }
      break;
    }
  }

  // 2. Fallback / supplement with EPUB 2 NCX TOC
  const ncxItem =
    (spineTocId ? manifestById.get(spineTocId) : null) ||
    Array.from(manifestById.values()).find(
      (i) =>
        i.mediaType === 'application/x-dtbncx+xml' ||
        i.href.toLowerCase().endsWith('.ncx'),
    );

  if (ncxItem) {
    const ncxPath = resolveArchivePath(opfDir, ncxItem.href);
    const ncxEntry = findZipEntryCaseInsensitive(zip, ncxPath);
    if (ncxEntry) {
      const ncxText = await ncxEntry.async('string');
      const ncxDoc = parser.parseFromString(ncxText, 'application/xml');
      const ncxDir = getDirName(ncxPath);
      const navPoints = Array.from(ncxDoc.getElementsByTagName('navPoint'));
      for (const np of navPoints) {
        const textNode = np.getElementsByTagName('text')[0];
        const contentNode = np.getElementsByTagName('content')[0];
        const label = textNode?.textContent?.replace(/\s+/g, ' ').trim() || '';
        const src = contentNode?.getAttribute('src') || '';
        if (!label || !src) continue;
        const target = resolveArchivePath(ncxDir, src);
        if (!tocMap.has(target)) {
          tocMap.set(target, label);
        }
      }
    }
  }

  return tocMap;
}

function getXmlElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const all = Array.from(root.getElementsByTagName('*'));
  const target = localName.toLowerCase();
  return all.filter((el) => {
    const local = (el.localName || el.tagName.split(':').pop() || '').toLowerCase();
    return local === target;
  });
}

export async function parseLocalEpubFile(file: File): Promise<ParsedLocalImport> {
  if (file.size === 0) {
    throw new Error('所选 EPUB 文件为空，无法导入。');
  }
  if (file.size > MAX_EPUB_BYTES) {
    throw new Error('EPUB 文件超过 50 MB 大小限制。');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error('无法解压该 EPUB 文件，请确认文件完整且未受 DRM 加密保护。');
  }

  const entryNames = Object.keys(zip.files);
  if (entryNames.length > MAX_ZIP_ENTRIES) {
    throw new Error('EPUB 内部文件数量超出安全限制，已中止解析。');
  }

  const parser = new DOMParser();

  // 1. Locate OPF package document from META-INF/container.xml
  let opfPath: string | null = null;
  const containerEntry = findZipEntryCaseInsensitive(zip, 'META-INF/container.xml');
  if (containerEntry) {
    const containerXml = await containerEntry.async('string');
    const containerDoc = parser.parseFromString(containerXml, 'application/xml');
    const rootfiles = getXmlElementsByLocalName(containerDoc, 'rootfile');
    const fullPath = rootfiles[0]?.getAttribute('full-path');
    if (fullPath) {
      opfPath = resolveArchivePath('', fullPath);
    }
  }

  if (!opfPath) {
    opfPath =
      entryNames.find((name) => name.toLowerCase().endsWith('.opf')) ?? null;
  }

  if (!opfPath) {
    throw new Error('未在 EPUB 中找到有效的 OPF 目录清单文件（content.opf）。');
  }

  const opfEntry = findZipEntryCaseInsensitive(zip, opfPath);
  if (!opfEntry) {
    throw new Error(`找不到 EPUB 清单文件：${opfPath}`);
  }

  const opfDir = getDirName(opfPath);
  const opfXml = await opfEntry.async('string');
  const opfDoc = parser.parseFromString(opfXml, 'application/xml');

  // 2. Parse Dublin Core metadata
  const titleNodes = getXmlElementsByLocalName(opfDoc, 'title');
  const fallbackTitle = file.name.replace(/\.epub$/i, '').trim() || '未命名 EPUB';
  const title =
    titleNodes
      .map((n) => (n.textContent || '').replace(/\s+/g, ' ').trim())
      .find((t) => t.length > 0) || fallbackTitle;

  const creatorNodes = getXmlElementsByLocalName(opfDoc, 'creator');
  const authors = Array.from(
    new Set(
      creatorNodes
        .map((n) => (n.textContent || '').replace(/\s+/g, ' ').trim())
        .filter((a) => a.length > 0),
    ),
  );
  const author = authors.length > 0 ? authors.join('、') : '未知作者';

  const descNode = getXmlElementsByLocalName(opfDoc, 'description')[0];
  const summary =
    descNode?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 500) || null;

  const rightsNode = getXmlElementsByLocalName(opfDoc, 'rights')[0];
  const rightsText = rightsNode?.textContent?.replace(/\s+/g, ' ').trim();
  const license = rightsText
    ? `${rightsText}（用户本地导入 EPUB）`
    : '用户本地导入 EPUB 文件（版权归原作者或出版方所有）';

  // 3. Build manifest lookup
  const manifestById = new Map<
    string,
    { href: string; mediaType: string; properties: string }
  >();
  const manifestItems = getXmlElementsByLocalName(opfDoc, 'item');
  for (const item of manifestItems) {
    const id = item.getAttribute('id') || '';
    const href = item.getAttribute('href') || '';
    const mediaType = (item.getAttribute('media-type') || '').toLowerCase();
    const properties = (item.getAttribute('properties') || '').toLowerCase();
    if (id && href) {
      manifestById.set(id, { href, mediaType, properties });
    }
  }

  // 4. Extract validated raster cover image if present
  let cover: ParsedLocalImport['cover'] = null;
  let coverManifestItem:
    | { href: string; mediaType: string; properties: string }
    | undefined;

  // EPUB 3 cover-image property
  for (const item of manifestById.values()) {
    if (item.properties.split(/\s+/).includes('cover-image')) {
      coverManifestItem = item;
      break;
    }
  }

  // EPUB 2 <meta name="cover" content="cover-id" />
  if (!coverManifestItem) {
    const metas = getXmlElementsByLocalName(opfDoc, 'meta');
    for (const meta of metas) {
      if ((meta.getAttribute('name') || '').toLowerCase() === 'cover') {
        const coverId = meta.getAttribute('content') || '';
        if (coverId && manifestById.has(coverId)) {
          coverManifestItem = manifestById.get(coverId);
          break;
        }
      }
    }
  }

  // Fallback by common manifest id
  if (!coverManifestItem) {
    for (const [id, item] of manifestById.entries()) {
      if (
        item.mediaType.startsWith('image/') &&
        /cover/i.test(id) &&
        !item.mediaType.includes('svg')
      ) {
        coverManifestItem = item;
        break;
      }
    }
  }

  if (coverManifestItem) {
    const coverPath = resolveArchivePath(opfDir, coverManifestItem.href);
    const coverEntry = findZipEntryCaseInsensitive(zip, coverPath);
    if (coverEntry) {
      try {
        const rawBlob = await coverEntry.async('blob');
        const declared =
          coverManifestItem.mediaType || inferRasterMimeFromPath(coverPath);
        const validated = await validateRasterCoverBlob(rawBlob, declared);
        if (validated.ok) {
          cover = { blob: validated.blob, mimeType: validated.mimeType };
        }
      } catch {
        // Non-fatal: continue without cover
      }
    }
  }

  // 5. Parse TOC labels & walk reading spine in exact order
  const spineEl = getXmlElementsByLocalName(opfDoc, 'spine')[0];
  const spineTocId = spineEl?.getAttribute('toc') || null;
  const tocMap = await parseTocTitleMap(zip, opfDir, manifestById, spineTocId);

  const itemrefs = spineEl
    ? getXmlElementsByLocalName(spineEl, 'itemref')
    : [];

  const chapters: ParsedLocalImport['chapters'] = [];
  let totalChars = 0;

  for (const ref of itemrefs) {
    const idref = ref.getAttribute('idref') || '';
    const linear = (ref.getAttribute('linear') || 'yes').toLowerCase();
    if (!idref || linear === 'no') continue;

    const item = manifestById.get(idref);
    if (!item) continue;

    // Skip navigation documents themselves if marked as nav
    if (item.properties.split(/\s+/).includes('nav')) continue;

    const chapterPath = resolveArchivePath(opfDir, item.href);
    const entry = findZipEntryCaseInsensitive(zip, chapterPath);
    if (!entry) continue;

    const xhtml = await entry.async('string');
    const extracted = extractBlocksFromXhtml(xhtml);
    if (extracted.blocks.length === 0 || extracted.charCount === 0) continue;

    if (totalChars + extracted.charCount > MAX_TOTAL_TEXT_CHARS) {
      break;
    }

    const chapterOrder = chapters.length + 1;
    const chapterTitle =
      tocMap.get(chapterPath) ||
      extracted.detectedHeading ||
      `第 ${chapterOrder} 章`;

    chapters.push({
      order: chapterOrder,
      title: chapterTitle,
      blocks: extracted.blocks,
      plainText: extracted.plainText,
      charCount: extracted.charCount,
    });
    totalChars += extracted.charCount;
  }

  if (chapters.length === 0) {
    throw new Error(
      '未能从该 EPUB 中提取到可读文本章节（可能是纯图片扫描版或受 DRM 加密的 EPUB）。',
    );
  }

  return {
    format: 'epub',
    title,
    author,
    authors,
    summary,
    license,
    chapters,
    totalChars,
    cover,
    originalFile: file,
  };
}
