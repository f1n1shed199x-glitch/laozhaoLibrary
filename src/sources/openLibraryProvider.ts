import type { LocalBookRecord } from '../library/types';
import {
  fetchOpenLibraryWork,
  isSafeOpenLibraryUrl,
  searchOpenLibrary,
} from '../services/openLibraryClient';
import { saveBookPackage } from '../storage/libraryDb';
import type {
  OpenLibrarySearchItem,
  OpenLibraryWorkDetail,
} from '../types/openLibrary';

export const OPEN_LIBRARY_PROVIDER_ID = 'openlibrary-catalog';

export const ZLIB_COMPLIANCE_ASSESSMENT = {
  target: 'Z-Library',
  decision: '不直接接入代理抓取或文件下载（启用合法开放书目替代方案）',
  reasons: [
    {
      title: '版权与合规边界',
      detail:
        'Z-Library 长期存在版权争议且无公开合法授权 API。按照本图书馆「不提供未授权受版权保护电子书抓取或下载」的原则，不内置 Z-Library 代理抓取与下载接口。',
    },
    {
      title: '技术稳定性与账户安全',
      detail:
        'Z-Library 域名频繁变更、存在反爬挑战且需个人账号 Cookie；在 Cloudflare Pages Functions 中代持或转发第三方账号凭据存在安全与封禁风险。',
    },
    {
      title: '已落地的合法替代与书目关联能力',
      detail:
        '本阶段已接入国际权威非营利开放书目库 Open Library（Internet Archive 旗下官方公开 JSON API），支持中英文书名、作者与 ISBN 精确检索、出版与馆藏借阅状态识别，并可将书目收藏到本地书架以关联您合法取得的本地 EPUB / TXT 文件。',
    },
  ],
} as const;

export const openLibraryProvider = {
  id: OPEN_LIBRARY_PROVIDER_ID,
  name: '国际开放书目（Open Library）',
  shortName: '国际书目',
  domain: 'openlibrary.org',
  description:
    '阶段 E 合规国际书目与 ISBN 检索 Provider（Open Library / Internet Archive 官方开放 API），替代存在版权与反爬风险的 Z-Library 直接抓取。',
  search: searchOpenLibrary,
  getWorkDetail: fetchOpenLibraryWork,
};

export function buildOpenLibraryLocalBookId(workId: string): string {
  return `openlibrary:${workId}`;
}

export async function saveOpenLibraryToShelf(
  item: OpenLibrarySearchItem,
  workDetail: OpenLibraryWorkDetail | null,
  customCategory?: string,
): Promise<LocalBookRecord> {
  const nowIso = new Date().toISOString();
  const bookId = buildOpenLibraryLocalBookId(item.workId);

  const mergedSubjects =
    workDetail && workDetail.subjects.length > 0
      ? workDetail.subjects
      : item.subjects;

  const summaryParts = [
    workDetail?.description || null,
    item.subtitle ? `副标题：${item.subtitle}` : null,
    mergedSubjects.length > 0
      ? `主题词：${mergedSubjects.slice(0, 6).join(' · ')}`
      : null,
  ].filter(Boolean);

  const bookRecord: LocalBookRecord = {
    id: bookId,
    title: item.title,
    author: item.authorDisplay || '未知作者',
    authors: item.authors.length > 0 ? item.authors : ['未知作者'],
    category: customCategory?.trim() || '学术研究',
    format: 'catalog',
    sourceKind: 'openlibrary',
    sourceName: 'Open Library（国际开放书目）',
    sourceUrl: isSafeOpenLibraryUrl(item.detailUrl) ? item.detailUrl : null,
    sourceBookId: item.workId,
    revisionId: null,
    revisionTimestamp: null,
    license: `${item.accessLabel} · ${item.accessNote}`,
    dynasty: null,
    summary: summaryParts.length > 0 ? summaryParts.join('；') : null,
    publisher: item.publishers.length > 0 ? item.publishers.join(' / ') : null,
    publicationYear:
      workDetail?.firstPublishDate || item.firstPublishYear || null,
    isbn: item.isbns.length > 0 ? item.isbns.slice(0, 2).join(' / ') : null,
    holdings:
      item.editionCount > 0
        ? `Open Library 收录 ${item.editionCount} 个版本${
            item.languages.length > 0
              ? ` · 语言：${item.languages.join(', ')}`
              : ''
          }`
        : null,
    callNumber: item.workId,
    classification: null,
    accessType: item.accessType,
    onlineReadUrl: isSafeOpenLibraryUrl(item.onlineReadUrl)
      ? item.onlineReadUrl
      : null,
    chapterCount: 0,
    loadedChapterCount: 0,
    totalChars: 0,
    hasCover: false,
    hasOriginalFile: false,
    originalFileName: null,
    originalFileSize: null,
    importedAt: nowIso,
    updatedAt: nowIso,
  };

  return saveBookPackage({
    book: bookRecord,
    chapters: [],
  });
}
