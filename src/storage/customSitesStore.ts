import type { BrowserViewMode, CustomWebSite } from '../types/webBrowser';

const STORAGE_KEY = 'laozhao_library_custom_websites_v1';

const DEFAULT_STARTER_SITES: CustomWebSite[] = [
  {
    id: 'starter-wikipedia-zh',
    name: '中文维基百科',
    url: 'https://zh.wikipedia.org/wiki/Wikipedia:%E9%A6%96%E9%A1%B5',
    searchUrlTemplate:
      'https://zh.wikipedia.org/w/index.php?search={query}',
    note: '通用百科网站示例，可直接浏览或按关键词站内搜索',
    preferredMode: 'iframe',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastVisitedAt: null,
  },
  {
    id: 'starter-gutenberg',
    name: 'Project Gutenberg',
    url: 'https://www.gutenberg.org/',
    searchUrlTemplate:
      'https://www.gutenberg.org/ebooks/search/?query={query}',
    note: '自由公开域电子书与普通网页浏览示例',
    preferredMode: 'iframe',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastVisitedAt: null,
  },
  {
    id: 'starter-archive',
    name: 'Internet Archive',
    url: 'https://archive.org/',
    searchUrlTemplate: 'https://archive.org/search?query={query}',
    note: '互联网档案馆，含书籍、文献与历史网页',
    preferredMode: 'iframe',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastVisitedAt: null,
  },
  {
    id: 'starter-wikisource',
    name: '中文维基文库',
    url: 'https://zh.wikisource.org/wiki/Wikisource:%E9%A6%96%E9%A1%B5',
    searchUrlTemplate:
      'https://zh.wikisource.org/w/index.php?search={query}',
    note: '古籍与公开文献原始网页',
    preferredMode: 'iframe',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastVisitedAt: null,
  },
];

function generateSiteId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `site_${crypto.randomUUID()}`;
  }
  return `site_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function isValidHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Normalize user input into a safe http(s) URL.
 * Automatically prepends https:// when user types a domain like "example.com/books".
 */
export function normalizeUserWebUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractDomainLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

export function loadCustomSites(): CustomWebSite[] {
  if (typeof window === 'undefined') return DEFAULT_STARTER_SITES;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(DEFAULT_STARTER_SITES),
      );
      return [...DEFAULT_STARTER_SITES];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomWebSite =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.url === 'string' &&
        isValidHttpUrl(item.url),
    );
  } catch {
    return [...DEFAULT_STARTER_SITES];
  }
}

function persistCustomSites(sites: CustomWebSite[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sites));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function addCustomSite(input: {
  name: string;
  url: string;
  searchUrlTemplate?: string | null;
  note?: string | null;
  preferredMode?: BrowserViewMode;
}): CustomWebSite[] {
  const normalizedUrl = normalizeUserWebUrl(input.url);
  if (!normalizedUrl) {
    throw new Error('请输入有效的 http:// 或 https:// 网站地址。');
  }

  let normalizedTemplate: string | null = null;
  if (input.searchUrlTemplate && input.searchUrlTemplate.trim()) {
    const rawTpl = input.searchUrlTemplate.trim();
    const probe = normalizeUserWebUrl(rawTpl.replace(/\{query\}/g, 'test'));
    if (!probe) {
      throw new Error('站内搜索模板必须是有效的 http:// 或 https:// 地址。');
    }
    normalizedTemplate = /^[a-z][a-z0-9+.-]*:/i.test(rawTpl)
      ? rawTpl
      : `https://${rawTpl}`;
  }

  const current = loadCustomSites();
  const nextSite: CustomWebSite = {
    id: generateSiteId(),
    name: input.name.trim() || extractDomainLabel(normalizedUrl),
    url: normalizedUrl,
    searchUrlTemplate: normalizedTemplate,
    note: input.note?.trim() || null,
    preferredMode: input.preferredMode || 'iframe',
    createdAt: new Date().toISOString(),
    lastVisitedAt: null,
  };

  const next = [nextSite, ...current];
  persistCustomSites(next);
  return next;
}

export function updateCustomSite(
  id: string,
  patch: {
    name?: string;
    url?: string;
    searchUrlTemplate?: string | null;
    note?: string | null;
    preferredMode?: BrowserViewMode;
  },
): CustomWebSite[] {
  const current = loadCustomSites();
  const next = current.map((site) => {
    if (site.id !== id) return site;
    const nextUrl =
      patch.url !== undefined ? normalizeUserWebUrl(patch.url) : site.url;
    if (!nextUrl) {
      throw new Error('请输入有效的 http:// 或 https:// 网站地址。');
    }

    let nextTemplate = site.searchUrlTemplate;
    if (patch.searchUrlTemplate !== undefined) {
      const rawTpl = (patch.searchUrlTemplate || '').trim();
      if (!rawTpl) {
        nextTemplate = null;
      } else {
        const probe = normalizeUserWebUrl(rawTpl.replace(/\{query\}/g, 'test'));
        if (!probe) {
          throw new Error('站内搜索模板必须是有效的 http:// 或 https:// 地址。');
        }
        nextTemplate = /^[a-z][a-z0-9+.-]*:/i.test(rawTpl)
          ? rawTpl
          : `https://${rawTpl}`;
      }
    }

    return {
      ...site,
      name:
        patch.name !== undefined
          ? patch.name.trim() || extractDomainLabel(nextUrl)
          : site.name,
      url: nextUrl,
      searchUrlTemplate: nextTemplate,
      note: patch.note !== undefined ? patch.note?.trim() || null : site.note,
      preferredMode: patch.preferredMode ?? site.preferredMode,
    };
  });

  persistCustomSites(next);
  return next;
}

export function deleteCustomSite(id: string): CustomWebSite[] {
  const next = loadCustomSites().filter((site) => site.id !== id);
  persistCustomSites(next);
  return next;
}

export function touchCustomSiteVisited(id: string): CustomWebSite[] {
  const now = new Date().toISOString();
  const next = loadCustomSites().map((site) =>
    site.id === id ? { ...site, lastVisitedAt: now } : site,
  );
  persistCustomSites(next);
  return next;
}
