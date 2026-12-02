import type { LocalBookRecord } from '../library/types';
import {
  buildFallbackNlcPortals,
  fetchNlcBookDetail,
  isSafeNlcUrl,
  searchNlcCatalog,
} from '../services/nlcClient';
import { saveBookPackage } from '../storage/libraryDb';
import type {
  NlcCatalogDetail,
  NlcChannelDescriptor,
  NlcChannelId,
} from '../types/nlc';
import type { BookSourceAccessPolicy } from './types';

export const NLC_PROVIDER_ID = 'nlc-catalog';

export const NLC_CHANNELS_LIST: NlcChannelDescriptor[] = [
  {
    id: 'guji',
    searchType: '10024',
    showType: '1',
    label: '中华古籍资源库',
    shortLabel: '数字古籍',
    description: '善本与数字古籍影像书目，含善本书号、版本项与免费在线阅览入口',
    defaultAccessType: 'online_only',
    defaultAccessLabel: '官方免费在线阅览',
  },
  {
    id: 'ebooks',
    searchType: '1',
    showType: '1',
    label: '中文电子图书',
    shortLabel: '电子图书',
    description: '现当代中文图书书目，含作者、出版社、出版日期、ISBN 与摘要',
    defaultAccessType: 'auth_required',
    defaultAccessLabel: '需馆内/授权访问',
  },
  {
    id: 'minguo',
    searchType: '24',
    showType: '1',
    label: '民国图书',
    shortLabel: '民国图书',
    description: '民国时期公开书目与 MG 馆藏索书号体系，部分支持官方在线阅览',
    defaultAccessType: 'online_only',
    defaultAccessLabel: '官方在线阅览 / 馆藏书目',
  },
  {
    id: 'rare_union',
    searchType: '62',
    showType: '3',
    label: '中华古籍善本联合书目',
    shortLabel: '善本联合书目',
    description: '海内外联合馆藏善本书目、典藏号与收藏单位信息',
    defaultAccessType: 'online_only',
    defaultAccessLabel: '联合书目与书影在线阅览',
  },
  {
    id: 'guji_common',
    searchType: '10026',
    showType: '1',
    label: '普通古籍',
    shortLabel: '普通古籍',
    description: '国家图书馆普通古籍藏本、刻本版本与丛编信息',
    defaultAccessType: 'online_only',
    defaultAccessLabel: '官方免费在线阅览',
  },
];

export const ACCESS_POLICY_META: Record<
  BookSourceAccessPolicy,
  {
    label: string;
    shortLabel: string;
    toneClass: string;
    guidance: string;
  }
> = {
  public_downloadable: {
    label: '可合法下载资源',
    shortLabel: '可合法下载',
    toneClass: 'text-[#15803D]',
    guidance: '该资源处于公开域或开放许可，支持合法离线保存。',
  },
  online_only: {
    label: '仅限官方在线阅读',
    shortLabel: '仅在线阅读',
    toneClass: 'text-[#1E3A5F]',
    guidance: '国家图书馆官方平台提供公开在线影像阅览，不支持本站直接下载全文。',
  },
  auth_required: {
    label: '需登录 / 借阅或馆内授权',
    shortLabel: '需登录/授权',
    toneClass: 'text-[#B45309]',
    guidance: '受版权或馆藏借阅政策限制，需登录国图账号、到馆借阅或在馆内服务用机阅读。',
  },
};

export const nlcCatalogProvider = {
  id: NLC_PROVIDER_ID,
  name: '中国国家图书馆',
  shortName: '国图书目',
  domain: 'read.nlc.cn',
  description:
    '中国国家图书馆公开数字书目与馆藏信息检索（读者云门户 · 中华古籍资源库 / 电子图书 / 民国图书 / 善本联合书目），严格遵守官方访问权限，不绕过登录或版权限制。',
  capabilities: {
    search: true,
    bookDetail: true,
    chapterContent: false,
    pagination: true,
    accessPolicy: 'online_only' as BookSourceAccessPolicy,
  },
  channels: NLC_CHANNELS_LIST,
  getOfficialPortals: buildFallbackNlcPortals,
  search: searchNlcCatalog,
  getBookDetail: fetchNlcBookDetail,
};

function inferCategoryFromNlcDetail(detail: NlcCatalogDetail): string {
  if (
    detail.channel === 'guji' ||
    detail.channel === 'rare_union' ||
    detail.channel === 'guji_common'
  ) {
    if (detail.classification?.startsWith('史')) return '史学典籍';
    if (detail.classification?.startsWith('子')) return '哲学思想';
    return '古典文学';
  }
  if (detail.channel === 'minguo') return '现代文学';
  if (detail.subjects.some((s) => s.includes('史'))) return '史学典籍';
  if (detail.subjects.some((s) => s.includes('研究') || s.includes('学'))) {
    return '学术研究';
  }
  return '未分类';
}

export function buildNlcLocalBookId(detail: {
  searchType: string;
  indexName: string;
  fid: string;
}): string {
  return `nlc:${detail.searchType}:${detail.indexName}:${detail.fid}`;
}

/**
 * Save an NLC catalog entry to the local IndexedDB bookshelf as a catalog-only record.
 * Never fabricates chapters or downloads restricted full text.
 */
export async function saveNlcCatalogToShelf(
  detail: NlcCatalogDetail,
  customCategory?: string,
): Promise<LocalBookRecord> {
  const nowIso = new Date().toISOString();
  const bookId = buildNlcLocalBookId(detail);

  const summaryParts = [
    detail.summary,
    detail.edition ? `版本：${detail.edition}` : null,
    detail.series ? `丛编：${detail.series}` : null,
    detail.physicalDescription ? `载体形态：${detail.physicalDescription}` : null,
  ].filter(Boolean);

  const bookRecord: LocalBookRecord = {
    id: bookId,
    title: detail.title,
    author: detail.authorDisplay || '未知责任者',
    authors: detail.authors.length > 0 ? detail.authors : ['未知责任者'],
    category: customCategory?.trim() || inferCategoryFromNlcDetail(detail),
    format: 'catalog',
    sourceKind: 'nlc',
    sourceName: `中国国家图书馆 · ${detail.channelLabel}`,
    sourceUrl: isSafeNlcUrl(detail.detailUrl) ? detail.detailUrl : null,
    sourceBookId: detail.id,
    revisionId: null,
    revisionTimestamp: null,
    license: `${detail.accessLabel} · ${detail.accessNote}`,
    dynasty: null,
    summary: summaryParts.length > 0 ? summaryParts.join('；') : null,
    publisher: detail.publisher,
    publicationYear: detail.publicationDate,
    isbn: detail.isbn,
    holdings: detail.holdings,
    callNumber: detail.callNumber,
    classification: detail.classification,
    accessType: detail.accessType,
    onlineReadUrl: isSafeNlcUrl(detail.onlineReadUrl)
      ? detail.onlineReadUrl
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

export function getNlcChannelDescriptor(
  channelId: NlcChannelId,
): NlcChannelDescriptor {
  return (
    NLC_CHANNELS_LIST.find((ch) => ch.id === channelId) || NLC_CHANNELS_LIST[0]
  );
}
